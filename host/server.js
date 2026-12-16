import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const address = '127.0.0.1';
const playerPort = 3000;
const masterPort = 3001;

const clientAssets = fileURLToPath(new URL('../dist/client/assets/', import.meta.url));
const clientIndex = new URL('../dist/client/index.html', import.meta.url);
const backgroundFile = new URL('./scenes/forest-watchtower.png', import.meta.url);

const playerState = Object.freeze({ connected: true, assignment: 'pending' });
const activeScene = Object.freeze({
  name: 'Лесная сторожевая башня',
  backgroundUrl: '/api/scene/background',
});

function createEntrance({ port, role, index, background }) {
  const app = Fastify();
  const authority = `localhost:${port}`;
  const origin = `http://${authority}`;

  // Browsers share localhost cookies across ports. Keep tokens scoped to each entrance.
  const cookieName = `mm_${role}`;
  const sessions = new Set();
  const hasSession = (request) => sessions.has(request.cookies[cookieName]);

  app.register(cookie);
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });

    if (request.headers.host?.toLowerCase() !== authority) {
      return reply.code(400).send({ error: 'Invalid host' });
    }
    if (request.headers.origin !== undefined && request.headers.origin !== origin) {
      return reply.code(403).send({ error: 'Invalid origin' });
    }
  });

  app.register(staticFiles, { root: clientAssets, prefix: '/assets/', cacheControl: false });

  app.get('/', { exposeHeadRoute: false }, async (request, reply) => {
    if (!hasSession(request)) {
      const session = randomBytes(32).toString('base64url');
      sessions.add(session);
      reply.setCookie(cookieName, session, { path: '/', httpOnly: true, sameSite: 'strict' });
    }
    return reply.type('text/html; charset=utf-8').send(index);
  });

  app.register(async (api) => {
    api.addHook('onRequest', async (request, reply) => {
      // Some browser resource requests omit Origin even when sent from another port.
      const fetchSite = request.headers['sec-fetch-site'];
      if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        return reply.code(403).send({ error: 'Invalid request source' });
      }
      if (!hasSession(request)) {
        return reply.code(403).send({ error: 'Session required' });
      }
    });

    api.get('/session', async () => (
      role === 'master' ? { connected: true, scene: activeScene } : playerState
    ));

    if (role === 'master') {
      api.get('/scene/background', async (_, reply) => reply.type('image/png').send(background));
    }
  }, { prefix: '/api' });

  return app;
}

const [index, background] = await Promise.all([readFile(clientIndex), readFile(backgroundFile)]);
const player = createEntrance({ port: playerPort, role: 'player', index });
const master = createEntrance({ port: masterPort, role: 'master', index, background });

try {
  await player.listen({ host: address, port: playerPort });
  await master.listen({ host: address, port: masterPort });
} catch (error) {
  await Promise.all([player.close(), master.close()]);
  throw error;
}

console.log(`Player: http://localhost:${playerPort}`);
console.log(`Master: http://localhost:${masterPort}`);
