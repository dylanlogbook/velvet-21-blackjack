import { GameError } from './blackjack.js';
import { prismaPlayer } from './prisma-player.js';
import { claudePlayer } from './claude-player.js';
import { loadQoderSeat } from './seat-vault.js';
import { createUpstashStore } from './store.js';
import { createApi } from './api-core.js';

const MAX_BODY_BYTES = 8 * 1024;

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function readDelay(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

let apiPromise = null;

function getApi() {
  if (!apiPromise) {
    apiPromise = (async () => {
      const seat = loadQoderSeat();
      const store = createUpstashStore({
        ai: seat,
        prisma: prismaPlayer,
        claude: claudePlayer,
        aiDelay: readDelay('QODER_DELAY_MS', 900),
        dealerDelay: readDelay('DEALER_DELAY_MS', 700),
      });
      return createApi({ store });
    })();
    apiPromise.catch(() => {
      apiPromise = null;
    });
  }
  return apiPromise;
}

function parseJsonBody(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GameError(400, 'INVALID_JSON', 'Body permintaan bukan JSON yang valid.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GameError(400, 'INVALID_JSON', 'Body permintaan harus berupa objek JSON.');
  }
  return parsed;
}

async function readBody(req) {
  if (req.body !== undefined) {
    if (req.body === null) return {};
    if (Buffer.isBuffer(req.body)) return parseJsonBody(req.body.toString('utf8'));
    if (typeof req.body === 'string') return parseJsonBody(req.body);
    if (typeof req.body === 'object') {
      if (Array.isArray(req.body)) {
        throw new GameError(400, 'INVALID_JSON', 'Body permintaan harus berupa objek JSON.');
      }
      return req.body;
    }
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new GameError(413, 'BODY_TOO_LARGE', 'Permintaan terlalu besar.');
    }
    chunks.push(buffer);
  }
  return parseJsonBody(Buffer.concat(chunks).toString('utf8'));
}

function send(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...API_HEADERS,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Adaptor Vercel Functions (Node runtime) untuk satu pathname API.
 */
export function vercelHandler(pathname) {
  return async function handler(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    try {
      const api = await getApi();
      let body = {};
      if (method !== 'GET' && method !== 'HEAD') {
        body = await readBody(req);
      }
      const { status, payload } = await api({ method, pathname, body });
      send(res, status, payload);
    } catch (error) {
      if (error instanceof GameError) {
        send(res, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      console.error('[velvet21] Fungsi gagal:', error && error.message ? error.message : 'unknown');
      send(res, 500, {
        error: {
          code: 'INIT_FAILED',
          message: 'Meja belum siap. Periksa konfigurasi penyimpanan dan kunci Seat Qoder.',
        },
      });
    }
  };
}
