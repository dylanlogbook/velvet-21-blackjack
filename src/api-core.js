import { GameError } from './blackjack.js';

const ROUTES = new Map([
  ['/api/round/start', { method: 'POST', run: (table, body, at) => table.startRound(body.bet, at) }],
  ['/api/action', { method: 'POST', run: (table, body, at) => table.playerAction(body.action, at) }],
  ['/api/round/next', { method: 'POST', run: (table) => table.prepareNextRound() }],
  ['/api/comp', { method: 'POST', run: (table) => table.grantComp() }],
]);

function errorPayload(status, code, message) {
  return { status, payload: { error: { code, message } } };
}

/**
 * Handler API murni (tanpa pengetahuan HTTP framework). Dipakai oleh server
 * lokal dan oleh Vercel Functions.
 */
export function createApi({ store }) {
  if (!store) throw new Error('Store wajib disediakan.');

  return async function handleApi({ method, pathname, body = {} }) {
    try {
      if (pathname === '/api/health') {
        if (method !== 'GET') return errorPayload(405, 'METHOD_NOT_ALLOWED', 'Gunakan GET untuk endpoint ini.');
        const ok = await store.ping();
        if (!ok) return errorPayload(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan meja tidak merespons.');
        return { status: 200, payload: { ok: true, aiLoaded: true, storage: store.kind } };
      }

      if (pathname === '/api/state') {
        if (method !== 'GET') return errorPayload(405, 'METHOD_NOT_ALLOWED', 'Gunakan GET untuk endpoint ini.');
        const state = await store.transact((table, at) => {
          table.advance(at);
          return table.publicState();
        });
        return { status: 200, payload: state };
      }

      const route = ROUTES.get(pathname);
      if (!route) {
        return errorPayload(404, 'NOT_FOUND', 'Endpoint API tidak ditemukan.');
      }
      if (method !== route.method) {
        return errorPayload(405, 'METHOD_NOT_ALLOWED', `Gunakan ${route.method} untuk endpoint ini.`);
      }

      const state = await store.transact((table, at) => {
        table.advance(at);
        return route.run(table, body || {}, at);
      });
      return { status: 200, payload: state };
    } catch (error) {
      if (error instanceof GameError) {
        return errorPayload(error.status, error.code, error.message);
      }
      console.error('[velvet21] API error:', error && error.message ? error.message : 'unknown');
      return errorPayload(500, 'INTERNAL_ERROR', 'Terjadi kesalahan di meja. Coba lagi.');
    }
  };
}
