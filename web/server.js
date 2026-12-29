import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const maximumBodySize = 1024 * 1024;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(response, status, body) {
  if (response.writableEnded) return;
  const content = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(content),
    'Cache-Control': 'no-store'
  });
  response.end(content);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximumBodySize) throw new Error('Corps de requête trop volumineux.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new Error('JSON invalide.');
  }
}

function validRoom(value) {
  return typeof value === 'string' && /^\d{6}$/.test(value);
}

function validClientId(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 100;
}

function createRoom() {
  return { clients: new Map() };
}

function getClient(room, clientId) {
  return room?.clients.get(clientId);
}

function enqueue(client, message) {
  client.lastSeen = Date.now();
  if (client.waiter) {
    const waiter = client.waiter;
    client.waiter = null;
    clearTimeout(waiter.timer);
    sendJson(waiter.response, 200, { messages: [message] });
  } else {
    client.queue.push(message);
  }
}

function poll(client, request, response, timeoutMs) {
  client.lastSeen = Date.now();
  if (client.queue.length) {
    const messages = client.queue.splice(0, client.queue.length);
    sendJson(response, 200, { messages });
    return;
  }
  if (client.waiter) {
    sendJson(response, 409, { error: 'Une requête de polling est déjà active.' });
    return;
  }
  let waiter;
  waiter = {
    response,
    timer: setTimeout(() => {
      if (client.waiter !== waiter) return;
      client.waiter = null;
      sendJson(response, 200, { messages: [] });
    }, timeoutMs)
  };
  client.waiter = waiter;
  response.on('close', () => {
    if (client.waiter === waiter) {
      clearTimeout(waiter.timer);
      client.waiter = null;
    }
  });
}

async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Méthode non autorisée.' });
    return;
  }
  const relativePath = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = path.resolve(publicDirectory, relativePath);
  if (!filePath.startsWith(`${path.resolve(publicDirectory)}${path.sep}`)) {
    sendJson(response, 403, { error: 'Chemin interdit.' });
    return;
  }
  try {
    const information = await stat(filePath);
    if (!information.isFile()) throw new Error('Not a file');
    const content = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': 'no-cache'
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch {
    sendJson(response, 404, { error: 'Fichier introuvable.' });
  }
}

export function createAppServer({ pollTimeoutMs = 25000 } = {}) {
  const rooms = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (url.pathname === '/api/join' && request.method === 'POST') {
        const body = await readJson(request);
        if (!validRoom(body.room) || !validClientId(body.clientId)) {
          sendJson(response, 400, { error: 'Code de session ou identifiant invalide.' });
          return;
        }
        if (!rooms.has(body.room)) rooms.set(body.room, createRoom());
        const room = rooms.get(body.room);
        let client = getClient(room, body.clientId);
        if (!client) {
          if (room.clients.size >= 2) {
            sendJson(response, 409, { error: 'Cette session contient déjà deux appareils.' });
            return;
          }
          const peers = [...room.clients.keys()];
          client = { id: body.clientId, queue: [], waiter: null, lastSeen: Date.now() };
          room.clients.set(body.clientId, client);
          for (const peer of room.clients.values()) {
            if (peer.id !== body.clientId) {
              enqueue(peer, { kind: 'presence', event: 'joined', clientId: body.clientId });
            }
          }
          sendJson(response, 200, { ok: true, peers });
          return;
        }
        client.lastSeen = Date.now();
        sendJson(response, 200, { ok: true, peers: [...room.clients.keys()].filter((id) => id !== body.clientId) });
        return;
      }
      if (url.pathname === '/api/signal' && request.method === 'POST') {
        const body = await readJson(request);
        if (!validRoom(body.room) || !validClientId(body.from) || !validClientId(body.to)) {
          sendJson(response, 400, { error: 'Signal de connexion invalide.' });
          return;
        }
        const room = rooms.get(body.room);
        const sender = getClient(room, body.from);
        const recipient = getClient(room, body.to);
        if (!sender || !recipient) {
          sendJson(response, 404, { error: 'Appareil de destination introuvable.' });
          return;
        }
        enqueue(recipient, { kind: 'signal', from: body.from, payload: body.payload });
        sendJson(response, 200, { ok: true });
        return;
      }
      if (url.pathname === '/api/poll' && request.method === 'GET') {
        const room = rooms.get(url.searchParams.get('room'));
        const client = getClient(room, url.searchParams.get('clientId'));
        if (!client) {
          sendJson(response, 404, { error: 'Session introuvable.' });
          return;
        }
        poll(client, request, response, pollTimeoutMs);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        sendJson(response, 404, { error: 'Route introuvable.' });
        return;
      }
      await serveStatic(request, response, url.pathname);
    } catch (error) {
      sendJson(response, 400, { error: error.message || 'Requête invalide.' });
    }
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`NanaDrop Web disponible sur http://${host}:${port}`);
  });
}
