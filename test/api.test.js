import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApi } from '../src/api-core.js';
import { createUpstashStore, hasUpstashConfig } from '../src/store.js';

function makeAi() {
  return {
    name: 'Qoder',
    engine: 'Test Engine',
    locked: false,
    decideBet: () => 5,
    decideAction: () => 'stand',
  };
}

/** Server REST tiruan yang meniru subset perintah Redis yang dipakai UpstashStore. */
async function startFakeRedis() {
  const db = new Map();
  const commands = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer test-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let result = null;
      try {
        const args = JSON.parse(raw);
        const [command, ...rest] = args;
        const op = String(command).toUpperCase();
        commands.push(op);
        if (op === 'PING') {
          result = 'PONG';
        } else if (op === 'GET') {
          result = db.has(rest[0]) ? db.get(rest[0]) : null;
        } else if (op === 'SET') {
          const [key, value, ...flags] = rest;
          const nx = flags.map((flag) => String(flag).toUpperCase()).includes('NX');
          if (nx && db.has(key)) {
            result = null;
          } else {
            db.set(key, value);
            result = 'OK';
          }
        } else if (op === 'DEL') {
          result = db.delete(rest[0]) ? 1 : 0;
        } else if (op === 'EVAL') {
          const key = rest[2];
          const expected = rest[3];
          if (db.get(key) === expected) {
            db.delete(key);
            result = 1;
          } else {
            result = 0;
          }
        } else {
          throw new Error(`perintah tidak didukung: ${op}`);
        }
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    token: 'test-token',
    db,
    commands,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('hasUpstashConfig mendeteksi env KV_REST_API / UPSTASH_REDIS_REST', () => {
  assert.equal(hasUpstashConfig({}), false);
  assert.equal(hasUpstashConfig({ KV_REST_API_URL: 'https://x', KV_REST_API_TOKEN: 't' }), true);
  assert.equal(hasUpstashConfig({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }), true);
  assert.equal(hasUpstashConfig({ KV_REST_API_URL: 'https://x' }), false);
});

test('createUpstashStore gagal jelas bila kredensial Redis tidak ada', () => {
  assert.throws(
    () => createUpstashStore({ ai: makeAi(), env: {} }),
    /Redis belum dikonfigurasi/,
  );
});

test('UpstashStore + API bersifat stateless: state bertahan antar instance dan ronde selesai lewat polling', { timeout: 15000 }, async () => {
  const fake = await startFakeRedis();
  try {
    let clock = 100000;
    const shared = {
      ai: makeAi(),
      aiDelay: 500,
      dealerDelay: 300,
      now: () => clock,
      url: fake.url,
      token: fake.token,
      key: 'test:velvet21:table',
      lockKey: 'test:velvet21:table:lock',
      maxLockAttempts: 10,
    };

    // Dua instance store terpisah = mensimulasikan dua instance function Vercel.
    const apiCold1 = createApi({ store: createUpstashStore(shared) });
    const apiCold2 = createApi({ store: createUpstashStore(shared) });

    const health = await apiCold1({ method: 'GET', pathname: '/api/health' });
    assert.equal(health.status, 200);
    assert.deepEqual(health.payload, { ok: true, aiLoaded: true, storage: 'redis' });

    const initial = await apiCold1({ method: 'GET', pathname: '/api/state' });
    assert.equal(initial.status, 200);
    assert.equal(initial.payload.phase, 'betting');
    assert.equal(initial.payload.rev, 0);
    assert.ok(fake.db.has('test:velvet21:table'));

    // Mulai ronde dari instance kedua.
    let res = await apiCold2({ method: 'POST', pathname: '/api/round/start', body: { bet: 5 } });
    assert.equal(res.status, 200);
    let state = res.payload;
    assert.equal(state.round, 1);
    assert.ok(state.rev > 0);

    let guard = 0;
    let callFlip = false;
    while (state.phase !== 'settled') {
      guard += 1;
      assert.ok(guard < 60, `Ronde tidak selesai; fase ${state.phase}`);
      const api = callFlip ? apiCold1 : apiCold2;
      callFlip = !callFlip;

      if (state.phase === 'player_turn') {
        const you = state.seats.find((seat) => seat.id === 'you');
        const hand = you.hands[state.activeHandIndex];
        let action = 'stand';
        if (state.actions.hit && hand.total.value < 17) action = 'hit';
        const acted = await api({ method: 'POST', pathname: '/api/action', body: { action } });
        assert.equal(acted.status, 200, JSON.stringify(acted.payload));
        state = acted.payload;
      } else {
        // Waktu maju melewati aiDelay/dealerDelay; GET dari instance mana pun harus memajukan giliran.
        clock += 600;
        const polled = await api({ method: 'GET', pathname: '/api/state' });
        assert.equal(polled.status, 200);
        state = polled.payload;
      }
    }

    assert.equal(state.phase, 'settled');
    assert.equal(state.history.length, 1);
    const qoder = state.seats.find((seat) => seat.id === 'qoder');
    assert.ok(qoder.hands.length > 0);
    assert.ok(qoder.hands.every((hand) => hand.cards.every((card) => card.hidden === true)));
    assert.equal(JSON.stringify(qoder).includes('"rank"'), false);

    // Snapshot internal di Redis tetap menyimpan kartu asli Qoder untuk melanjutkan permainan.
    const internal = JSON.parse(fake.db.get('test:velvet21:table'));
    const internalQoder = internal.seats.find((seat) => seat.id === 'qoder');
    assert.ok(internalQoder.hands[0].cards.every((card) => typeof card.rank === 'string'));
    assert.equal(internal.phase, 'settled');

    // Lock selalu dilepas setelah transaksi.
    assert.equal(fake.db.has('test:velvet21:table:lock'), false);
    assert.ok(fake.commands.includes('SET'));
    assert.ok(fake.commands.includes('GET'));
    assert.ok(fake.commands.includes('EVAL'));

    // Instance ketiga (cold start lagi) membaca state final yang sama.
    const apiCold3 = createApi({ store: createUpstashStore(shared) });
    const finalPoll = await apiCold3({ method: 'GET', pathname: '/api/state' });
    assert.equal(finalPoll.status, 200);
    assert.equal(finalPoll.payload.phase, 'settled');
    assert.equal(finalPoll.payload.rev, state.rev);
    assert.equal(finalPoll.payload.history.length, 1);

    const next = await apiCold3({ method: 'POST', pathname: '/api/round/next', body: {} });
    assert.equal(next.status, 200);
    assert.equal(next.payload.phase, 'betting');
    assert.equal(next.payload.seats.every((seat) => seat.hands.length === 0), true);
  } finally {
    await fake.close();
  }
});
