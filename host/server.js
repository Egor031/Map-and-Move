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
  maximumImageBodyBytes, maximumSaveBodyBytes, prepareSceneMap, readAlignment, readBackgroundUpload, readCalibration,
  readEditorGeometry, readSelectedCell,
} from './scene-map.js';
import { assignItemIdentities, readSceneMarkup } from './scene-markup.js';
import {
  createScene, isIdentifier, loadSceneCatalog, newSceneMapBase, readName, saveSceneCatalog, sceneGridSize,
} from './scene-catalog.js';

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

const backgroundPaths = { master: '/scene/background', player: '/player/background' };
const players = new Map();
const entrances = [];
let version = 0;
let sceneEpoch = 0;
let pendingOperation = Promise.resolve();
let catalog;

function backgroundUrl(scene, role) {
  return `/api${backgroundPaths[role]}/${scene.id}?revision=${scene.map.revision}`;
}

function sceneSnapshot({ id, name, tokens, map }, role) {
  const { bounds, calibration, revision, artwork } = map;
  return {
    id, name, tokens, gridSize: sceneGridSize, bounds,
    width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY,
    calibration, backgroundRevision: revision, backgroundUrl: backgroundUrl({ id, map }, role), ...artwork,
  };
}

function editorSnapshot(session) {
  if (session.editing?.mode !== 'edit') return session.editing;
  const scene = catalog.scenes.get(session.editing.sceneId);
  const { sceneVersion, selectedCell, gridReset, backgroundReset, markup } = scene.map;
  return {
    mode: 'edit',
    scene: { ...sceneSnapshot(scene, 'master'), sceneVersion, selectedCell, gridReset, backgroundReset, markup },
  };
}

function snapshotFor(session) {
  const state = { connected: true, version };
  const active = catalog.scenes.get(catalog.activeId);
  if (session.role === 'player') {
    const tokenId = active.assignments.get(session.id);
    return tokenId
      ? { ...state, assignment: 'assigned', tokenId, scene: sceneSnapshot(active, 'player'), sceneEpoch }
      : { ...state, assignment: 'pending' };
  }

  return {
    ...state, scene: sceneSnapshot(active, 'master'), sceneEpoch,
    catalog: {
      folders: Array.from(catalog.folders.values()),
      scenes: Array.from(catalog.scenes.values(), (scene) => ({
        id: scene.id, name: scene.name, folderId: scene.folderId, backgroundUrl: backgroundUrl(scene, 'master'),
      })),
    },
    editing: editorSnapshot(session),
    players: Array.from(players.values(), (player) => ({
      id: player.id,
      name: player.name,
      tokenId: active.assignments.get(player.id) ?? null,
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

function isMapCoordinate(value, minimum, maximum) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}

function enqueueOperation(operation) {
  const outcome = pendingOperation.then(operation);
  pendingOperation = outcome.then(() => undefined, () => undefined);
  return outcome;
}

function recordCommand(session, id) {
  const result = { ok: true, version: ++version };
  session.results.set(id, result);
  return result;
}

function matchesEditor(session, { sceneId, draftId }) {
  const { editing } = session;
  return editing?.mode === 'edit'
    ? draftId === undefined && editing.sceneId === sceneId
    : editing?.mode === 'create' && sceneId === undefined && editing.draftId === draftId;
}

async function persistCatalog(next, background, previous) {
  try {
    await saveSceneCatalog(sceneDataDirectory, next, background, previous);
  } catch (error) {
    console.error('Could not save the scene catalog:', error);
    return false;
  }
  return true;
}

async function applyCatalogCommand(session, command) {
  switch (command.type) {
    case 'create-folder': {
      const name = readName(command.name);
      if (!name) return 'Укажите название папки';
      const id = randomUUID();
      const next = { ...catalog, folders: new Map(catalog.folders).set(id, { id, name }) };
      if (!await persistCatalog(next)) return 'Не удалось сохранить папку';
      catalog = next;
      return;
    }
    case 'select-scene': {
      if (!catalog.scenes.has(command.sceneId)) return 'Сцена не найдена';
      if (command.sceneId === catalog.activeId) return;
      const next = { ...catalog, activeId: command.sceneId };
      if (!await persistCatalog(next)) return 'Не удалось переключить сцену';
      catalog = next;
      sceneEpoch += 1;
      return;
    }
    case 'enter-edit':
      if (!catalog.scenes.has(command.sceneId)) return 'Сцена не найдена';
      session.editing = { mode: 'edit', sceneId: command.sceneId };
      return;
    case 'enter-create':
      if (!isIdentifier(command.draftId)) return 'Некорректный черновик сцены';
      if (command.folderId !== null && !catalog.folders.has(command.folderId)) return 'Папка не найдена';
      session.editing = { mode: 'create', draftId: command.draftId, folderId: command.folderId };
      return;
    case 'exit-edit':
      if (!matchesEditor(session, command)) return 'Откройте редактор сцены';
      session.editing = null;
      return;
    default:
      return 'Неизвестная команда';
  }
}

function applyTableCommand(session, command) {
  const { sceneId, x, y } = command;
  const scene = catalog.scenes.get(catalog.activeId);
  if (command.type === 'move') {
    if (!isIdentifier(command.tokenId)) return 'Некорректный токен';
    if (session.role === 'player' && scene.assignments.get(session.id) !== command.tokenId) {
      return 'Можно перемещать только свой токен';
    }
  }
  if (sceneId !== catalog.activeId || command.sceneEpoch !== sceneEpoch) return 'Активная сцена изменилась';
  const { minX, minY, maxX, maxY } = scene.map.bounds;
  if (!isMapCoordinate(x, minX, maxX) || !isMapCoordinate(y, minY, maxY)) return 'Координаты за пределами карты';
  if (command.type === 'place-player') {
    const player = players.get(command.playerId);
    if (!player) return 'Игрок не найден';
    if (scene.assignments.has(player.id)) return;
    const id = randomUUID();
    scene.tokens.push({ id, name: player.name, x, y });
    scene.assignments.set(player.id, id);
    return;
  }
  const token = scene.tokens.find(({ id }) => id === command.tokenId);
  if (!token) return 'Токен не найден';
  Object.assign(token, { x, y });
}

function processCommand(session, command, acknowledge) {
  if (!isIdentifier(command?.id)) return acknowledge({ ok: false, error: 'Некорректная команда' });
  if (session.role === 'player' && command.type !== 'move') {
    const error = command.type === 'place-player'
      ? 'Размещать токены может только мастер'
      : 'Редактировать каталог может только мастер';
    return acknowledge({ ok: false, error });
  }
  return enqueueOperation(async () => {
    const saved = session.results.get(command.id);
    if (saved) return acknowledge(saved);
    const error = command.type === 'move' || command.type === 'place-player'
      ? applyTableCommand(session, command)
      : await applyCatalogCommand(session, command);
    if (error) return acknowledge({ ok: false, error });
    acknowledge(recordCommand(session, command.id));
    publishSnapshots();
  });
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

function editorTargetError(session, command) {
  const { sceneId, draftId } = command ?? {};
  if (draftId === undefined) {
    if (!catalog.scenes.has(sceneId)) return { status: 404, error: 'Сцена не найдена' };
  } else if (sceneId !== undefined || !isIdentifier(draftId)) {
    return { status: 400, error: 'Некорректная команда' };
  }
  if (!matchesEditor(session, command)) return { status: 403, error: 'Откройте редактор сцены' };
  const { folderId } = session.editing;
  if (session.editing.mode === 'create' && folderId !== null && !catalog.folders.has(folderId)) {
    return { status: 404, error: 'Папка не найдена' };
  }
}

function matchesBackground(request, etag) {
  const tags = request.headers['if-none-match']?.split(',');
  return tags?.some((tag) => {
    const value = tag.trim();
    return value === '*' || value === etag || value === `W/${etag}`;
  });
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
        id: randomUUID(), role, connections: 0, results: new Map(), editing: null,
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

    api.get(`${backgroundPaths[role]}/:sceneId`, async (request, reply) => {
      const { sceneId } = request.params;
      const scene = catalog.scenes.get(sceneId);
      if (role === 'player' && (sceneId !== catalog.activeId || !scene.assignments.has(getSession(request).id))) {
        return reply.code(403).send({ error: 'Active scene assignment required' });
      }
      const { revision } = request.query;
      if (!scene || revision !== scene.map.revision) {
        return reply.code(404).send({ error: 'Background revision not found' });
      }
      const etag = `"${sceneId}-${revision}"`;
      reply.headers({ 'Cache-Control': 'private, no-cache', ETag: etag });
      if (matchesBackground(request, etag)) return reply.code(304).send();
      return reply.type(scene.map.contentType).send(scene.map.image);
    });

    if (role === 'master') {
      api.post('/scene/background/inspect', { bodyLimit: maximumImageBodyBytes }, async (request, reply) => {
        const session = getSession(request);
        return enqueueOperation(async () => {
          const failure = editorTargetError(session, request.body);
          if (failure) return reply.code(failure.status).send({ ok: false, error: failure.error });
          const background = await readBackgroundUpload(request.body.image);
          if ('error' in background) return reply.code(400).send({ ok: false, error: background.error });
          const { pixels, contentType } = background;
          return { ok: true, pixels, contentType };
        });
      });

      api.post('/scene/save', { bodyLimit: maximumSaveBodyBytes }, async (request, reply) => {
        const command = request.body;
        const session = getSession(request);
        if (!isIdentifier(command?.id)) {
          return reply.code(400).send({ ok: false, error: 'Некорректная команда' });
        }

        return enqueueOperation(async () => {
          const saved = session.results.get(command.id);
          if (saved) return saved;
          const failure = editorTargetError(session, command);
          if (failure) return reply.code(failure.status).send({ ok: false, error: failure.error });

          const scene = catalog.scenes.get(command.sceneId);
          const name = command.name === undefined ? scene?.name : readName(command.name);
          if (!name) return reply.code(400).send({ ok: false, error: 'Укажите название сцены' });

          const calibration = readCalibration(command.calibration);
          if (!calibration) return reply.code(400).send({ ok: false, error: 'Некорректная калибровка карты' });

          if (scene) {
            if (typeof command.baseSceneVersion !== 'string' || typeof command.baseRevision !== 'string') {
              return reply.code(400).send({ ok: false, error: 'Не указана версия состояния или фона сцены' });
            }
            if (command.baseSceneVersion !== scene.map.sceneVersion || command.baseRevision !== scene.map.revision) {
              return reply.code(409).send({ ok: false, error: 'Сцена изменилась. Откройте редактор заново' });
            }
          } else if (command.image === undefined) {
            return reply.code(400).send({ ok: false, error: 'Выберите изображение для новой сцены' });
          }

          const background = command.image === undefined ? undefined : await readBackgroundUpload(command.image);
          if (background && 'error' in background) return reply.code(400).send({ ok: false, error: background.error });
          const previous = scene?.map ?? newSceneMapBase(background);
          const draft = readSceneMarkup(command.markup, expandBounds(previous.bounds, calibration));
          if (!draft) return reply.code(400).send({ ok: false, error: 'Некорректная разметка сцены' });
          const { pixels } = background ?? previous;
          let selectedCell;
          if (command.selectedCell !== undefined) {
            if (command.alignment !== undefined) {
              return reply.code(400).send({ ok: false, error: 'Некорректная подгонка сетки' });
            }
            selectedCell = readSelectedCell(command.selectedCell, sceneGridSize);
          } else if (command.alignment !== undefined) {
            const alignment = readAlignment(command.alignment, pixels);
            selectedCell = alignment && selectedCellFromAlignment(alignment, calibration, pixels, sceneGridSize);
          }
          if (selectedCell === null) {
            return reply.code(400).send({ ok: false, error: 'Некорректная подгонка сетки' });
          }
          const geometry = readEditorGeometry(command, previous, calibration, background);
          if (!geometry) return reply.code(400).send({ ok: false, error: 'Некорректные данные для сброса карты' });
          const markup = assignItemIdentities(draft, previous.markup.items, scene?.tokens ?? []);
          const map = prepareSceneMap(previous, calibration, selectedCell, background, geometry, markup);
          const updated = scene
            ? { ...scene, name, map }
            : createScene({ id: randomUUID(), name, folderId: session.editing.folderId }, map);
          const next = { ...catalog, scenes: new Map(catalog.scenes).set(updated.id, updated) };

          if (!await persistCatalog(next, background && map, scene?.map)) {
            return reply.code(500).send({ ok: false, error: 'Не удалось сохранить карту' });
          }
          catalog = next;
          if (!scene) session.editing = null;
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

const [index, savedCatalog] = await Promise.all([
  readFile(clientIndex),
  loadSceneCatalog(sceneDataDirectory, backgroundFile),
]);
catalog = savedCatalog;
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
