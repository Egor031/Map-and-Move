import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import Fastify from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';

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

const activeScene = {
  name: 'Лесная сторожевая башня',
  width: 90,
  height: 60,
  tokens: [
    { id: 'scout', name: 'Разведчик', x: 32, y: 37 },
    { id: 'guard', name: 'Страж', x: 57, y: 38 },
  ],
};
const backgroundPaths = { master: '/scene/background', player: '/player/background' };
const players = new Map();
const entrances = [];
let version = 0;

function snapshotFor(session) {
  const state = { connected: true, version };
  if (session.role === 'player' && session.tokenId === null) {
    return { ...state, assignment: 'pending' };
  }

  const scene = { ...activeScene, backgroundUrl: `/api${backgroundPaths[session.role]}` };
  if (session.role === 'player') {
    return { ...state, assignment: 'assigned', tokenId: session.tokenId, scene };
  }

  return {
    ...state,
    scene,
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

function isMapCoordinate(value, maximum) {
  return Number.isFinite(value) && value >= 0 && value <= maximum;
}

function processCommand(session, command, acknowledge) {
  const reject = (error) => acknowledge({ ok: false, error });
  if (!isIdentifier(command?.id) || !isIdentifier(command.tokenId)) {
    return reject('Некорректная команда');
  }

  if (command.type === 'assign') {
    if (session.role !== 'master') return reject('Назначать токены может только мастер');
    if (!isIdentifier(command.playerId)) return reject('Некорректный игрок');
  } else if (command.type === 'move') {
    if (session.role !== 'player') return reject('Перемещать токен может назначенный игрок');
    if (!isMapCoordinate(command.x, activeScene.width) || !isMapCoordinate(command.y, activeScene.height)) {
      return reject('Координаты за пределами карты');
    }
  } else {
    return reject('Неизвестная команда');
  }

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
    const token = activeScene.tokens.find(({ id }) => id === command.tokenId);
    token.x = command.x;
    token.y = command.y;
  }

  const result = { ok: true, version: ++version };
  session.results.set(command.id, result);
  acknowledge(result);
  publishSnapshots();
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

function createEntrance({ hostname, port, role, index, background }) {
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
      'Content-Security-Policy': `default-src 'self'; connect-src 'self' ws://${authority}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'`,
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
        id: randomUUID(), role, tokenId: null, connections: 0, results: new Map(),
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
      return reply.type('image/png').send(background);
    });
  }, { prefix: '/api' });

  return { app, io, origin };
}

const [index, background] = await Promise.all([readFile(clientIndex), readFile(backgroundFile)]);
const player = createEntrance({ hostname: playerIp ?? 'localhost', port: playerPort, role: 'player', index, background });
const master = createEntrance({ hostname: 'localhost', port: masterPort, role: 'master', index, background });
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
