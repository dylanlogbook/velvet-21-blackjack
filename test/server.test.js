import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const SERVER_PATH = path.join(path.dirname(__filename), '..', 'server.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, logs, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (child.exitCode !== null) {
      throw new Error(`Server berhenti lebih awal (exit ${child.exitCode}): ${logs.stderr}`);
    }
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // server belum siap
    }
    await sleep(120);
  }
  throw new Error(`Server tidak siap dalam ${timeout}ms: ${logs.stderr}`);
}

test('server HTTP, polling, static, keamanan berkas terkunci, dan satu ronde penuh', { timeout: 30000 }, async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = { stdout: '', stderr: '' };
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      QODER_DELAY_MS: '10',
      DEALER_DELAY_MS: '10',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => { logs.stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { logs.stderr += chunk.toString(); });

  try {
    await waitForHealth(base, child, logs);

    // ---------------------------------------------------------- static & headers
    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers.get('content-type'), /text\/html/);
    assert.match(indexRes.headers.get('content-security-policy') || '', /default-src 'self'/);
    const indexHtml = await indexRes.text();
    assert.match(indexHtml, /Velvet <em>21<\/em>/);
    assert.match(indexHtml, /id="dock"/);

    const jsRes = await fetch(`${base}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type'), /javascript/);
    const appJs = await jsRes.text();
    assert.match(appJs, /Velvet 21/);
    assert.equal(appJs.includes('EventSource'), false, 'klien harus memakai polling, bukan SSE');

    // Berkas terkunci, kunci lokal, dan sumber server tidak boleh bisa diunduh lewat HTTP.
    for (const blocked of [
      '/seats/qoder/qoder-seat.locked',
      '/server.js',
      '/src/seat-vault.js',
      '/..%2fserver.js',
      '/%2e%2e/package.json',
      '/../package.json',
    ]) {
      const res = await fetch(`${base}${blocked}`);
      assert.ok(res.status >= 400, `${blocked} seharusnya tidak dapat diakses (status ${res.status})`);
    }

    // ---------------------------------------------------------- initial state
    const getState = async () => {
      const res = await fetch(`${base}/api/state`);
      assert.equal(res.status, 200);
      return res.json();
    };
    const post = async (route, body) => {
      const res = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json();
      return { status: res.status, data };
    };

    const health0 = await (await fetch(`${base}/api/health`)).json();
    assert.deepEqual(health0, { ok: true, aiLoaded: true, storage: 'memory' });

    let state = await getState();
    const initialRev = state.rev;
    assert.equal(state.phase, 'betting');
    assert.equal(state.seats.length, 4);
    const qoder = state.seats.find((seat) => seat.id === 'qoder');
    assert.equal(qoder.name, 'Qoder');
    assert.equal(qoder.engine, 'Q-EDGE');
    assert.equal(qoder.locked, true);
    assert.equal(state.seats.find((seat) => seat.id === 'ai3').name, 'Prisma');
    assert.equal(state.seats.find((seat) => seat.id === 'ai4').name, 'Claude');
    assert.equal(state.seats.find((seat) => seat.id === 'ai4').active, true);

    // Endpoint SSE lama sudah tidak ada.
    const oldSse = await fetch(`${base}/api/events`);
    assert.equal(oldSse.status, 404);

    // ---------------------------------------------------------- validation errors
    for (const [bet, code] of [[7, 'INVALID_BET_STEP'], [0, 'BET_TOO_LOW'], [505, 'BET_TOO_HIGH'], ['x', 'INVALID_BET']]) {
      const bad = await post('/api/round/start', { bet });
      assert.equal(bad.status, 400, `bet ${bet} seharusnya 400`);
      assert.equal(bad.data.error.code, code);
    }
    const badJson = await fetch(`${base}/api/round/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error.code, 'INVALID_JSON');

    const notTurn = await post('/api/action', { action: 'hit' });
    assert.equal(notTurn.status, 409);
    assert.equal(notTurn.data.error.code, 'NOT_YOUR_TURN');

    const unknown = await fetch(`${base}/api/tidak-ada`);
    assert.equal(unknown.status, 404);

    const wrongMethod = await fetch(`${base}/api/state`, { method: 'POST', body: '{}' });
    assert.equal(wrongMethod.status, 405);

    // ---------------------------------------------------------- play one full round via polling
    const started = await post('/api/round/start', { bet: 5 });
    assert.equal(started.status, 200);
    state = started.data;
    assert.equal(state.round, 1);
    assert.ok(state.rev > initialRev);

    let guard = 0;
    let lastRevSeen = state.rev;
    while (state.phase !== 'settled') {
      guard += 1;
      assert.ok(guard < 100, `Ronde tidak selesai; fase ${state.phase}`);
      assert.ok(state.rev >= lastRevSeen, 'rev tidak boleh mundur');
      lastRevSeen = state.rev;

      if (state.phase === 'player_turn') {
        const youTurn = state.seats.find((seat) => seat.id === 'you');
        const hand = youTurn.hands[state.activeHandIndex];
        assert.ok(state.actions, 'actions harus tersedia saat giliran pemain');
        let action = 'stand';
        if (state.actions.hit && hand.total.value < 17) action = 'hit';
        else if (state.actions.double && hand.total.value === 11) action = 'double';
        const acted = await post('/api/action', { action });
        assert.equal(acted.status, 200, JSON.stringify(acted.data));
        state = acted.data;
      } else {
        // Poll GET /api/state memajukan giliran Qoder/dealer yang sudah dueAt.
        await sleep(25);
        state = await getState();
      }
    }

    assert.equal(state.phase, 'settled');
    assert.equal(state.dealer.holeRevealed, true);
    assert.equal(state.history.length, 1);
    assert.equal(state.history[0].round, 1);
    const you = state.seats.find((seat) => seat.id === 'you');
    const qoderAfter = state.seats.find((seat) => seat.id === 'qoder');
    assert.ok(qoderAfter.hands.every((hand) => hand.cards.every((card) => card.hidden === true)));
    assert.equal(JSON.stringify(qoderAfter).includes('"rank"'), false);
    for (const seat of [you, qoderAfter]) {
      assert.ok(Number.isFinite(seat.bankroll) && seat.bankroll >= 0);
      assert.equal(Math.round((seat.payout - seat.wager) * 100) / 100, seat.net);
      const sumBet = seat.hands.reduce((sum, hand) => sum + hand.bet, 0);
      const sumPayout = seat.hands.reduce((sum, hand) => sum + hand.payout, 0);
      assert.equal(Math.round(sumBet * 100) / 100, seat.wager);
      assert.equal(Math.round(sumPayout * 100) / 100, seat.payout);
    }
    assert.ok(state.log.some((entry) => entry.round === 1 && /Kamu:/.test(entry.text)));
    const qoderLogs = state.log.filter((entry) => entry.seat === 'qoder').map((entry) => entry.text).join(' | ');
    assert.equal(/[♠♥♦♣]/.test(qoderLogs), false, 'log Qoder tidak boleh menyebut kartu');

    // ---------------------------------------------------------- prepare next round
    const prepared = await post('/api/round/next', {});
    assert.equal(prepared.status, 200);
    assert.equal(prepared.data.phase, 'betting');
    assert.equal(prepared.data.seats.every((seat) => seat.hands.length === 0), true);
    assert.equal(prepared.data.history.length, 1);
    assert.equal(prepared.data.dealer.cards.length, 0);

    // Health tetap hidup dan state final konsisten.
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.deepEqual(health, { ok: true, aiLoaded: true, storage: 'memory' });
  } finally {
    await new Promise((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* abaikan */ }
        resolve();
      }, 1500);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try { child.kill(); } catch { /* abaikan */ }
    });
  }
});
