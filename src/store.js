import crypto from 'node:crypto';

import { Table, GameError } from './blackjack.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeTableFactory({ ai, prisma, claude, aiDelay, dealerDelay, now }) {
  return (snapshot) => new Table({
    ai,
    prisma: prisma || null,
    claude: claude || null,
    snapshot,
    aiDelay,
    dealerDelay,
    now,
  });
}

/**
 * Penyimpanan lokal dalam memori proses. Snapshot disimpan sebagai JSON string
 * agar semantiknya sama dengan Redis (state selalu bersih dari referensi hidup).
 */
export function createMemoryStore(options = {}) {
  const createTable = makeTableFactory(options);
  let stored = null;
  let queue = Promise.resolve();

  async function run(fn) {
    const now = typeof options.now === 'function' ? options.now() : Date.now();
    const snapshot = stored ? JSON.parse(stored) : null;
    const table = createTable(snapshot);
    const before = table.revision;
    let result;
    let error = null;
    try {
      result = await fn(table, now);
    } catch (caught) {
      error = caught;
    }
    if (!stored || table.revision !== before) {
      stored = JSON.stringify(table.toSnapshot());
    }
    if (error) throw error;
    return result;
  }

  return {
    kind: 'memory',
    transact(fn) {
      const next = queue.then(() => run(fn), () => run(fn));
      queue = next.catch(() => {});
      return next;
    },
    async ping() {
      return true;
    },
  };
}

function resolveUpstashConfig(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '';
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '';
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

export function hasUpstashConfig(env = process.env) {
  return Boolean(resolveUpstashConfig(env));
}

/**
 * Penyimpanan persisten untuk Vercel: Upstash Redis lewat REST API (tanpa SDK).
 * Setiap transaksi mengunci state meja secara singkat dengan SET NX PX, memuat
 * snapshot, menjalankan perubahan, lalu menyimpan bila revision berubah.
 */
export function createUpstashStore(options = {}) {
  const config = options.url && options.token
    ? { url: options.url.replace(/\/+$/, ''), token: options.token }
    : resolveUpstashConfig(options.env || process.env);
  if (!config) {
    throw new Error(
      'Penyimpanan Redis belum dikonfigurasi. Hubungkan integrasi Upstash for Redis '
      + 'atau set KV_REST_API_URL dan KV_REST_API_TOKEN.',
    );
  }

  const createTable = makeTableFactory(options);
  const key = options.key || 'velvet21:table';
  const lockKey = options.lockKey || `${key}:lock`;
  const lockTtlMs = Number.isFinite(options.lockTtlMs) ? options.lockTtlMs : 5000;
  const maxLockAttempts = Number.isFinite(options.maxLockAttempts) ? options.maxLockAttempts : 40;

  async function command(args) {
    let res;
    try {
      res = await fetch(config.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
        cache: 'no-store',
      });
    } catch {
      throw new GameError(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan meja sedang tidak dapat dihubungi.');
    }
    if (!res.ok) {
      throw new GameError(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan meja sedang bermasalah.');
    }
    let data;
    try {
      data = await res.json();
    } catch {
      throw new GameError(503, 'STORAGE_UNAVAILABLE', 'Respons penyimpanan tidak valid.');
    }
    if (data && data.error) {
      throw new GameError(503, 'STORAGE_UNAVAILABLE', 'Perintah penyimpanan ditolak.');
    }
    return data ? data.result : null;
  }

  async function acquireLock() {
    const token = crypto.randomUUID();
    for (let attempt = 0; attempt < maxLockAttempts; attempt += 1) {
      const result = await command(['SET', lockKey, token, 'NX', 'PX', String(lockTtlMs)]);
      if (result === 'OK') return token;
      await sleep(25 + Math.floor(Math.random() * 25));
    }
    throw new GameError(503, 'TABLE_BUSY', 'Meja sedang sibuk. Coba lagi sebentar.');
  }

  async function releaseLock(token) {
    try {
      await command([
        'EVAL',
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        '1',
        lockKey,
        token,
      ]);
    } catch {
      try {
        const current = await command(['GET', lockKey]);
        if (current === token) await command(['DEL', lockKey]);
      } catch {
        // Lock akan kedaluwarsa sendiri lewat TTL.
      }
    }
  }

  return {
    kind: 'redis',
    async transact(fn) {
      const token = await acquireLock();
      try {
        const now = typeof options.now === 'function' ? options.now() : Date.now();
        const raw = await command(['GET', key]);
        let snapshot = null;
        if (raw) {
          try {
            snapshot = typeof raw === 'string' ? JSON.parse(raw) : raw;
          } catch {
            snapshot = null;
          }
        }
        const table = createTable(snapshot);
        const before = table.revision;
        let result;
        let error = null;
        try {
          result = await fn(table, now);
        } catch (caught) {
          error = caught;
        }
        if (!snapshot || table.revision !== before) {
          await command(['SET', key, JSON.stringify(table.toSnapshot())]);
        }
        if (error) throw error;
        return result;
      } finally {
        await releaseLock(token);
      }
    },
    async ping() {
      const result = await command(['PING']);
      return result === 'PONG';
    },
  };
}

export function createStoreFromEnv(options = {}) {
  if (options.forceMemory) return createMemoryStore(options);
  if (hasUpstashConfig(options.env || process.env)) return createUpstashStore(options);
  return createMemoryStore(options);
}
