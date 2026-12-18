import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import Fastify from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { expandBounds, selectedCellFromAlignment } from '../shared/scene-geometry.js';
import {
  loadSceneMap, maximumImageBodyBytes, maximumSaveBodyBytes, readAlignment, readBackgroundUpload, readCalibration,
  readEditorGeometry, readSelectedCell, saveSceneMap,
} from './scene-map.js';
import { assignItemIdentities, readSceneMarkup } from './scene-markup.js';

const loopback = '127.0.0.1';
const playerPort = 3000;
const masterPort = 3001;
const playerIp = process.env.MM_PLAYER_IP;
if (playerIp !== undefined && (!isIPv4(playerIp) || playerIp === '0.0.0.0')) {
  throw new Error('MM_PLAYER_IP must be a specific IPv4 address (0.0.0.0 is not allowed)');
}

const clientAssets = fileURLToPath(new URL('../dist/client/assets/', import.meta.url));
const clientIndex = new URL('../dist/client/index.html', import.meta.url);
const backgroundFile = new URL('./scenes/forest-watchtower.png', import.meta.url);
const sceneDataDirectory = resolve(process.env.MM_SCENE_DATA_DIR || fileURLToPath(new URL('../.mm-data/', import.meta.url)));

const activeScene = {
  id: 'forest-watchtower',
  name: 'Лесная сторожевая башня',
  gridSize: 5,
  tokens: [
    { id: 'scout', name: 'Разведчик', x: 32, y: 37 },
    { id: 'guard', name: 'Страж', x: 57, y: 38 },
  ],
};
const initialSceneBounds = { minX: 0, minY: 0, maxX: 90, maxY: 60 };
const backgroundPaths = { master: '/scene/background', player: '/player/background' };
const players = new Map();
const entrances = [];
let version = 0;
let pendingEditorOperation = Promise.resolve();
let sceneMap;

function snapshotFor(session) {
  const state = { connected: true, version };
  if (session.role === 'player' && session.tokenId === null) {
    return { ...state, assignment: 'pending' };
  }

  const { bounds } = sceneMap;
  const scene = {
    ...activeScene,
    bounds,
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
    calibration: sceneMap.calibration,
    backgroundRevision: sceneMap.revision,
    backgroundUrl: `/api${backgroundPaths[session.role]}?revision=${sceneMap.revision}`,
    ...sceneMap.artwork,
  };
  if (session.role === 'player') {
    return { ...state, assignment: 'assigned', tokenId: session.tokenId, scene };
  }

  const masterScene = { ...scene, sceneVersion: sceneMap.sceneVersion };
  return {
    ...state,
    scene: session.editingSceneId === activeScene.id ? {
      ...masterScene,
      selectedCell: sceneMap.selectedCell,
      gridReset: sceneMap.gridReset,
      backgroundReset: sceneMap.backgroundReset,
      markup: sceneMap.markup,
    } : masterScene,
    editingSceneId: session.editingSceneId,
    players: Array.from(players.values(), (player) => ({
      id: player.id,
      name: player.name,
      tokenId: player.tokenId,
      connected: player.connections > 0,
    })),
  };
}

function publishSnapshots() {
  for (const entrance of entrances) {
    for (const socket of entrance.io.sockets.sockets.values()) {
      socket.emit('snapshot', snapshotFor(socket.data.session));
    }
  }
}

function isIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-z0-9_-]/i.test(value);
}

function isMapCoordinate(value, minimum, maximum) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

function enqueueEditorOperation(operation) {
  const outcome = pendingEditorOperation.then(operation);
  pendingEditorOperation = outcome.then(() => undefined, () => undefined);
  return outcome;
}

function recordCommand(session, id) {
  const result = { ok: true, version: ++version };
  session.results.set(id, result);
  return result;
}

function processCommand(session, command, acknowledge) {
  const reject = (error) => acknowledge({ ok: false, error });
  if (!isIdentifier(command?.id)) return reject('Некорректная команда');

  if (command.type === 'enter-edit' || command.type === 'exit-edit') {
    if (session.role !== 'master') return reject('Редактировать сцену может только мастер');
    if (command.sceneId !== activeScene.id) return reject('Сцена не найдена');
    return enqueueEditorOperation(() => {
      const saved = session.results.get(command.id);
      if (saved) return acknowledge(saved);

      session.editingSceneId = command.type === 'enter-edit' ? activeScene.id : null;
      acknowledge(recordCommand(session, command.id));
      publishSnapshots();
    });
  }

  if (!isIdentifier(command.tokenId)) return reject('Некорректная команда');
  if (command.type === 'assign') {
    if (session.role !== 'master') return reject('Назначать токены может только мастер');
    if (!isIdentifier(command.playerId)) return reject('Некорректный игрок');
  } else if (command.type === 'move') {
    if (session.role !== 'player') return reject('Перемещать токен может назначенный игрок');
  } else {
    return reject('Неизвестная команда');
  }

  function applyGameCommand() {
    // Each session represents one participant for the lifetime of the host.
    const saved = session.results.get(command.id);
    if (saved) return acknowledge(saved);

    if (command.type === 'assign') {
      const player = players.get(command.playerId);
      if (!player) return reject('Игрок не найден');
      if (!activeScene.tokens.some(({ id }) => id === command.tokenId)) return reject('Токен не найден');
      if (Array.from(players.values()).some((other) => other !== player && other.tokenId === command.tokenId)) {
        return reject('Токен уже назначен другому игроку');
      }
      player.tokenId = command.tokenId;
    } else {
      if (session.tokenId !== command.tokenId) return reject('Можно перемещать только свой токен');
      const { minX, minY, maxX, maxY } = sceneMap.bounds;
      if (!isMapCoordinate(command.x, minX, maxX) || !isMapCoordinate(command.y, minY, maxY)) {
        return reject('Координаты за пределами карты');
      }
      const token = activeScene.tokens.find(({ id }) => id === command.tokenId);
      token.x = command.x;
      token.y = command.y;
    }

    acknowledge(recordCommand(session, command.id));
    publishSnapshots();
  }

  if (session.role === 'master') return enqueueEditorOperation(applyGameCommand);
  return applyGameCommand();
}

function sourceError(headers, authority, origin) {
  if (headers.host?.toLowerCase() !== authority) return { status: 400, message: 'Invalid host' };
  if (headers.origin !== undefined && headers.origin !== origin) {
    return { status: 403, message: 'Invalid origin' };
  }
}

function invalidFetchSite(headers) {
  const fetchSite = headers['sec-fetch-site'];
  return fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none';
}

function createEntrance({ hostname, port, role, index }) {
  const app = Fastify();
  const authority = `${hostname}:${port}`;
  const origin = `http://${authority}`;

  // Browsers share localhost cookies across ports. Keep tokens scoped to each entrance.
  const cookieName = `mm_${role}`;
  const sessions = new Map();
  const getSession = (request) => sessions.get(request.cookies[cookieName]);
  const getSocketSession = (request) => sessions.get(app.parseCookie(request.headers.cookie ?? '')[cookieName]);
  const io = new Server(app.server, { serveClient: false, maxHttpBufferSize: 4096 });
  const transportSessions = new Map();

  // Fastify's HTTP hooks do not cover Engine.IO requests and WebSocket upgrades.
  io.engine.use((request, _, next) => {
    const error = sourceError(request.headers, authority, origin);
    if (error || invalidFetchSite(request.headers)) return next(new Error('Invalid request source'));

    const session = getSocketSession(request);
    const { searchParams } = new URL(request.url, origin);
    const [sid, duplicateSid] = searchParams.getAll('sid');
    if (!session || duplicateSid !== undefined || (sid !== undefined && transportSessions.get(sid) !== session)) {
      return next(new Error('Session required'));
    }
    next();
  });

  io.engine.on('connection', (transport) => {
    transportSessions.set(transport.id, getSocketSession(transport.request));
    transport.once('close', () => transportSessions.delete(transport.id));
  });

  io.use((socket, next) => {
    const session = transportSessions.get(socket.conn.id);
    if (!session) return next(new Error('Session required'));
    socket.data.session = session;
    next();
  });

  io.on('connection', (socket) => {
    const session = socket.data.session;
    socket.on('command', (command, acknowledge) => {
      if (typeof acknowledge === 'function') processCommand(session, command, acknowledge);
    });

    if (session.role === 'player') {
      if (!players.has(session.id)) {
        session.name = `Игрок ${players.size + 1}`;
        players.set(session.id, session);
      }
      session.connections += 1;
      socket.on('disconnect', () => {
        session.connections -= 1;
        if (session.connections === 0) {
          version += 1;
          publishSnapshots();
        }
      });

      if (session.connections === 1) {
        version += 1;
        publishSnapshots();
        return;
      }
    }
    socket.emit('snapshot', snapshotFor(session));
  });

  app.addHook('preClose', async () => {
    io.engine.close();
  });

  app.register(cookie);
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'self'; connect-src 'self' ws://${authority}; ${role === 'master' ? "img-src 'self' blob:; " : ''}base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'`,
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });

    const error = sourceError(request.headers, authority, origin);
    if (error) {
      return reply.code(error.status).send({ error: error.message });
    }
  });

  app.register(staticFiles, { root: clientAssets, prefix: '/assets/', cacheControl: false });

  app.get('/', { exposeHeadRoute: false }, async (request, reply) => {
    if (!getSession(request)) {
      const credential = randomBytes(32).toString('base64url');
      sessions.set(credential, {
        id: randomUUID(), role, tokenId: null, connections: 0, results: new Map(), editingSceneId: null,
      });
      reply.setCookie(cookieName, credential, { path: '/', httpOnly: true, sameSite: 'strict' });
    }
    return reply.type('text/html; charset=utf-8').send(index);
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      // Some browser resource requests omit Origin even when sent from another port.
      if (invalidFetchSite(request.headers)) {
        return reply.code(403).send({ error: 'Invalid request source' });
      }
      if (!getSession(request)) {
        return reply.code(403).send({ error: 'Session required' });
      }
    });

    api.get('/session', async (request) => snapshotFor(getSession(request)));

    api.get(backgroundPaths[role], async (request, reply) => {
      if (role === 'player' && getSession(request).tokenId === null) {
        return reply.code(403).send({ error: 'Assignment required' });
      }
      const { revision } = request.query;
      if (revision !== undefined && revision !== sceneMap.revision) {
        return reply.code(404).send({ error: 'Background revision not found' });
      }
      return reply.type(sceneMap.contentType).send(sceneMap.image);
    });

    if (role === 'master') {
      api.post('/scene/background/inspect', { bodyLimit: maximumImageBodyBytes }, async (request, reply) => {
        const session = getSession(request);
        if (request.body?.sceneId !== activeScene.id) {
          return reply.code(400).send({ ok: false, error: 'Сцена не найдена' });
        }
        return enqueueEditorOperation(async () => {
          if (session.editingSceneId !== activeScene.id) {
            return reply.code(403).send({ ok: false, error: 'Откройте редактор сцены' });
          }
          const background = await readBackgroundUpload(request.body.image);
          if ('error' in background) return reply.code(400).send({ ok: false, error: background.error });
          const { pixels, contentType } = background;
          return { ok: true, pixels, contentType };
        });
      });

      api.post('/scene/save', { bodyLimit: maximumSaveBodyBytes }, async (request, reply) => {
        const command = request.body;
        const session = getSession(request);
        if (!isIdentifier(command?.id) || command.sceneId !== activeScene.id) {
          return reply.code(400).send({ ok: false, error: 'Некорректная команда' });
        }

        return enqueueEditorOperation(async () => {
          const saved = session.results.get(command.id);
          if (saved) return saved;
          if (session.editingSceneId !== activeScene.id) {
            return reply.code(403).send({ ok: false, error: 'Откройте редактор сцены' });
          }

          const calibration = readCalibration(command.calibration);
          if (!calibration) return reply.code(400).send({ ok: false, error: 'Некорректная калибровка карты' });

          if (typeof command.baseSceneVersion !== 'string') {
            return reply.code(400).send({ ok: false, error: 'Не указана версия состояния сцены' });
          }
          if (command.baseSceneVersion !== sceneMap.sceneVersion) {
            return reply.code(409).send({ ok: false, error: 'Сцена изменилась. Откройте редактор заново' });
          }
          if (command.image === undefined || command.baseRevision !== undefined) {
            if (typeof command.baseRevision !== 'string') {
              return reply.code(400).send({ ok: false, error: 'Не указана версия фона сцены' });
            }
            if (command.baseRevision !== sceneMap.revision) {
              return reply.code(409).send({ ok: false, error: 'Фон сцены изменился. Откройте редактор заново' });
            }
          }

          const draft = readSceneMarkup(command.markup, expandBounds(sceneMap.bounds, calibration));
          if (!draft) return reply.code(400).send({ ok: false, error: 'Некорректная разметка сцены' });

          const background = command.image === undefined ? undefined : await readBackgroundUpload(command.image);
          if (background && 'error' in background) return reply.code(400).send({ ok: false, error: background.error });
          const { pixels } = background ?? sceneMap;
          let selectedCell;
          if (command.selectedCell !== undefined) {
            if (command.alignment !== undefined) {
              return reply.code(400).send({ ok: false, error: 'Некорректная подгонка сетки' });
            }
            selectedCell = readSelectedCell(command.selectedCell, activeScene.gridSize);
          } else if (command.alignment !== undefined) {
            const alignment = readAlignment(command.alignment, pixels);
            selectedCell = alignment && selectedCellFromAlignment(alignment, calibration, pixels, activeScene.gridSize);
          }
          if (selectedCell === null) {
            return reply.code(400).send({ ok: false, error: 'Некорректная подгонка сетки' });
          }
          const geometry = readEditorGeometry(command, sceneMap, calibration, background);
          if (!geometry) return reply.code(400).send({ ok: false, error: 'Некорректные данные для сброса карты' });
          const markup = assignItemIdentities(draft, sceneMap.markup.items, activeScene.tokens);

          try {
            sceneMap = await saveSceneMap(sceneDataDirectory, sceneMap, calibration, selectedCell, background, geometry, markup);
          } catch (error) {
            console.error('Could not save the scene map:', error);
            return reply.code(500).send({ ok: false, error: 'Не удалось сохранить карту' });
          }
          const result = recordCommand(session, command.id);
          reply.send(result);
          publishSnapshots();
          return reply;
        });
      });
    }
  }, { prefix: '/api' });

  return { app, io, origin };
}

const [index, savedSceneMap] = await Promise.all([
  readFile(clientIndex),
  loadSceneMap(sceneDataDirectory, backgroundFile, initialSceneBounds, activeScene.gridSize),
]);
sceneMap = savedSceneMap;
const player = createEntrance({ hostname: playerIp ?? 'localhost', port: playerPort, role: 'player', index });
const master = createEntrance({ hostname: 'localhost', port: masterPort, role: 'master', index });
entrances.push(player, master);

try {
  await player.app.listen({ host: playerIp ?? loopback, port: playerPort });
  await master.app.listen({ host: loopback, port: masterPort });
} catch (error) {
  await Promise.all([player.app.close(), master.app.close()]);
  throw error;
}

console.log(`Player: ${player.origin}`);
console.log(`Master: ${master.origin}`);
