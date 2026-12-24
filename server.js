'use strict';

const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { networkInterfaces } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');
const { WebSocketServer, qrSvg } = require('./vendor/pairing.cjs');

const port = Number(process.env.PORT || 8000);
const makeTicket = () => randomBytes(18).toString('base64url');
const tickets = { host: makeTicket(), blue: makeTicket(), orange: makeTicket() };
const keys = ['up', 'down', 'left', 'right', 'boost', 'dash'];
const files = new Map([
  ['/index.html', 'text/html; charset=utf-8'],
  ['/style.css', 'text/css; charset=utf-8'],
  ['/script.js', 'text/javascript; charset=utf-8']
].map(([path, mime]) => [path, { mime, body: readFileSync(join(__dirname, path.slice(1))) }]));

function localHost(request) {
  return request.socket.remoteAddress === '127.0.0.1'
    && new URL('http://' + request.headers.host).hostname === '127.0.0.1';
}

function pairingOptions() {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter(address => address.family === 'IPv4' && !address.internal
        && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address.address))
      .map(address => ({ name, ip: address.address }))
  ).sort((a, b) => Number(b.name === 'en0') - Number(a.name === 'en0'))
    .map(({ name, ip }) => {
      const option = { name, ip };
      for (const team of ['blue', 'orange']) {
        const url = 'http://' + ip + ':' + port + '/?mode=controller&team=' + team + '#pair=' + tickets[team];
        option[team] = { url, qr: 'data:image/svg+xml;base64,' + Buffer.from(qrSvg(url)).toString('base64') };
      }
      return option;
    });
}

const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (request.method === 'GET' && path === '/pairing' && localHost(request)) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ host: tickets.host, options: pairingOptions() }));
      return;
    }
    const asset = request.method === 'GET' && files.get(path === '/' ? '/index.html' : path);
    if (asset) {
      response.setHeader('Content-Type', asset.mime);
      response.end(asset.body);
      return;
    }
  } catch {
    response.writeHead(400).end();
    return;
  }
  response.writeHead(404).end();
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 2048 });
const controllers = new Set();
let host;
let state;

function send(socket, message) {
  if (socket?.readyState === 1) socket.send(JSON.stringify(message));
}

server.on('upgrade', (request, socket, head) => {
  try {
    const origin = 'http://' + request.headers.host;
    const url = new URL(request.url, origin);
    const ticket = url.searchParams.get('ticket');
    const team = ['blue', 'orange'].find(color => tickets[color] === ticket);
    const arena = ticket === tickets.host && localHost(request);
    if (url.pathname !== '/connect' || request.headers.origin !== origin
        || (!arena && !team) || (team && controllers.size >= 8)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, client => {
      client.on('error', () => {});
      client.alive = true;
      client.on('pong', () => { client.alive = true; });
      if (arena) attachArena(client);
      else attachController(client, team);
    });
  } catch {
    socket.destroy();
  }
});

function attachArena(client) {
  if (host?.readyState === 1) {
    client.close(4009, 'Arena already open');
    return;
  }
  host = client;
  for (const controller of controllers) send(host, controller.message('hello'));
  client.on('message', raw => {
    const message = parse(raw);
    if (message?.type !== 'state' || !message.state) return;
    state = { type: 'state', id: 'arena', role: 'game', state: message.state };
    for (const controller of controllers) send(controller, state);
  });
  client.on('close', () => {
    if (host !== client) return;
    host = undefined;
    state = undefined;
    for (const controller of controllers) send(controller, { type: 'bye', role: 'game', id: 'arena' });
  });
}

function attachController(client, team) {
  const id = randomUUID();
  const message = (type, fields = {}) => ({ type, id, role: 'controller', slot: team, ...fields });
  client.message = message;
  controllers.add(client);
  send(host, message('hello'));
  if (state) send(client, state);
  client.on('message', raw => {
    const data = parse(raw);
    if (data?.type === 'input' && data.input) {
      const input = Object.fromEntries(keys.map(key => [key, data.input[key] === true]));
      for (const axis of ['stickX', 'stickY']) {
        const value = data.input[axis];
        input[axis] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
      }
      send(host, message('input', { input }));
    }
    if (data?.type === 'action' && ['start', 'pause'].includes(data.action)) {
      send(host, message('action', { action: data.action }));
    }
  });
  client.on('close', () => {
    controllers.delete(client);
    send(host, message('bye'));
  });
}

function parse(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

setInterval(() => {
  for (const client of sockets.clients) {
    if (client.readyState !== 1) continue;
    if (!client.alive) {
      client.terminate();
      continue;
    }
    client.alive = false;
    client.ping();
  }
}, 5000).unref();

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? 'That port is already in use. Try PORT=8001 node server.js.'
    : error.message);
  process.exitCode = 1;
});

server.listen(port, '0.0.0.0', () => {
  console.log('Open Turbo Arena on your Mac: http://127.0.0.1:' + port);
});
