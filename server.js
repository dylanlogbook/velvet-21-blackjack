import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { Table, GameError } from './src/blackjack.js';
import { prismaPlayer } from './src/prisma-player.js';
import { claudePlayer } from './src/claude-player.js';
import { loadQoderSeat } from './src/seat-vault.js';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY_BYTES = 8 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

const sseClients = new Set();
let table = null;

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function sendEvent(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        fail(new GameError(413, 'BODY_TOO_LARGE', 'Permintaan terlalu besar.'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new GameError(400, 'INVALID_JSON', 'Body permintaan harus berupa objek JSON.'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new GameError(400, 'INVALID_JSON', 'Body permintaan bukan JSON yang valid.'));
      }
    });
    req.on('error', () => fail(new GameError(400, 'REQUEST_ERROR', 'Permintaan terputus.')));
  });
}

function handleSse(req, res) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1200\n\n');
  res.write(`event: state\ndata: ${JSON.stringify(table.publicState())}\n\n`);
  sseClients.add(res);
  req.on('close', () => {
    sseClients.delete(res);
  });
  res.on('error', () => {
    sseClients.delete(res);
  });
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.');
    return;
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    sendError(res, 400, 'BAD_PATH', 'Path tidak valid.');
    return;
  }
  if (relative.includes('\0')) {
    sendError(res, 400, 'BAD_PATH', 'Path tidak valid.');
    return;
  }
  const resolved = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendError(res, 403, 'FORBIDDEN', 'Akses ditolak.');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    sendError(res, 404, 'NOT_FOUND', 'Halaman tidak ditemukan.');
    return;
  }
  if (!stat.isFile()) {
    sendError(res, 404, 'NOT_FOUND', 'Halaman tidak ditemukan.');
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(resolved);
  stream.on('error', () => {
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
}

async function handleApi(req, res, pathname) {
  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, aiLoaded: true });
    return;
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    sendJson(res, 200, table.publicState());
    return;
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    handleSse(req, res);
    return;
  }

  const postRoutes = new Map([
    ['/api/round/start', async (body) => table.startRound(body.bet)],
    ['/api/action', async (body) => table.playerAction(body.action)],
    ['/api/round/next', async () => table.prepareNextRound()],
    ['/api/comp', async () => table.grantComp()],
  ]);

  if (postRoutes.has(pathname)) {
    if (req.method !== 'POST') {
      sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Gunakan POST untuk endpoint ini.');
      return;
    }
    const body = await readJsonBody(req);
    const state = await postRoutes.get(pathname)(body);
    sendJson(res, 200, state);
    return;
  }

  sendError(res, 404, 'NOT_FOUND', 'Endpoint API tidak ditemukan.');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
      return;
    }

    serveStatic(req, res, pathname);
  } catch (error) {
    if (res.writableEnded) return;
    if (error instanceof GameError) {
      sendError(res, error.status, error.code, error.message);
      return;
    }
    console.error('[velvet21] Kesalahan server:', error && error.message ? error.message : 'unknown');
    sendError(res, 500, 'INTERNAL_ERROR', 'Terjadi kesalahan di meja. Coba lagi.');
  }
});

const heartbeat = setInterval(() => {
  for (const client of sseClients) {
    try {
      client.write(': ping\n\n');
    } catch {
      sseClients.delete(client);
    }
  }
}, 20000);

function shutdown(signal) {
  clearInterval(heartbeat);
  if (table) table._clearTimer();
  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      // abaikan
    }
  }
  sseClients.clear();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

function start() {
  let seat;
  try {
    seat = loadQoderSeat();
  } catch (error) {
    console.error('Gagal membuka Seat Qoder terkunci.');
    console.error(error && error.message ? error.message : 'Kesalahan tidak dikenal.');
    console.error('Pastikan berkas seats/qoder/qoder-seat.locked dan vault kunci lokal tersedia.');
    process.exit(1);
  }

  const readDelay = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  table = new Table({
    ai: seat,
    prisma: prismaPlayer,
    claude: claudePlayer,
    onChange: (state) => sendEvent('state', state),
    aiDelay: readDelay('QODER_DELAY_MS', 900),
    dealerDelay: readDelay('DEALER_DELAY_MS', 700),
  });

  server.on('error', (error) => {
    if (error && error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} sudah dipakai. Jalankan dengan PORT lain, misalnya: PORT=3100 npm start`);
    } else {
      console.error('Server gagal berjalan:', error && error.message ? error.message : 'unknown');
    }
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : PORT;
    const displayHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
    console.log('');
    console.log('  VELVET 21 — Private Blackjack Table');
    console.log(`  Buka di browser : http://${displayHost}:${port}`);
    console.log(`  Seat 01 Kamu · Seat 02 ${seat.name} · Seat 03 Prisma · Seat 04 Claude`);
    console.log('');
  });
}

start();
