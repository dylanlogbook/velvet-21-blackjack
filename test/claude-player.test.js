import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseClaudeAction, cardValue, claudePlayer } from '../src/claude-player.js';
import { prismaPlayer } from '../src/prisma-player.js';
import { Table } from '../src/blackjack.js';

const ALL = ['hit', 'stand', 'double', 'split'];
const act = (cards, dealerUpcard, legalActions = ALL, extra = {}) =>
  chooseClaudeAction({ cards, dealerUpcard, legalActions, ...extra }).action;

test('keputusan selalu termasuk aksi legal', () => {
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'K'];
  for (const a of ranks) for (const b of ranks) for (const up of ranks) {
    for (const legal of [['hit', 'stand'], ['stand'], ALL]) {
      assert.ok(legal.includes(act([a, b], up, legal)), `${a},${b} vs ${up}`);
    }
  }
});

test('hard hand', () => {
  assert.equal(act(['K', 'Q'], '6'), 'stand');
  assert.equal(act(['10', '2'], '10'), 'hit');
  assert.equal(act(['10', '3'], '6'), 'stand');
});

test('soft hand', () => {
  assert.equal(act(['A', '7'], '9'), 'hit');
  assert.equal(act(['A', '7'], '7'), 'stand');
  assert.equal(act(['A', '2'], '10', ['hit', 'stand']), 'hit');
});

test('split', () => {
  assert.equal(act(['A', 'A'], '6'), 'split');
  assert.equal(act(['8', '8'], '10'), 'split');
  assert.equal(act(['K', 'K'], '6'), 'stand');
  assert.notEqual(act(['8', '8'], '10', ['hit', 'stand']), 'split');
});

test('double hanya bila legal', () => {
  assert.equal(act(['6', '5'], '6'), 'double');
  assert.equal(act(['6', '5'], '6', ['hit', 'stand']), 'hit');
});

test('total 21 berhenti, kartu diredaksi diabaikan', () => {
  assert.equal(act(['7', '4', 'K'], '5', ['hit', 'stand']), 'stand');
  assert.equal(cardValue({ hidden: true }), null);
  const view = { cards: ['10', '6'], dealerUpcard: '10', legalActions: ['hit', 'stand'] };
  assert.deepEqual(
    chooseClaudeAction({ ...view, seenCards: [{ hidden: true }] }),
    chooseClaudeAction(view),
  );
});

test('input tidak valid ditolak', () => {
  assert.throws(() => act(['10', '6'], '10', []));
  assert.throws(() => act([{ hidden: true }, '6'], '10'));
});

test('peluang tiap aksi berjumlah 1', () => {
  const { options } = chooseClaudeAction({ cards: ['8', '8'], dealerUpcard: 'A', legalActions: ALL });
  for (const o of options) assert.ok(Math.abs(o.pWin + o.pPush + o.pLoss - 1) < 1e-9);
});

// ------------------------------------------------------------------ alur meja
// Qoder di sini hanya stub tes engine (stand); seat terkunci tidak disentuh.

const card = (rank) => ({
  id: `x${Math.random()}`,
  rank,
  suit: 'spades',
  value: rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(rank) ? 10 : Number(rank),
});

/** Urutan bagi: you, qoder, prisma, claude, upcard, lalu kartu kedua, hole, sisanya. */
function play({ claude: hand, up, after = [], player = claudePlayer }) {
  const table = new Table({
    ai: { name: 'Qoder', engine: 'stub', decideBet: () => 5, decideAction: () => 'stand' },
    prisma: prismaPlayer,
    claude: player,
    aiDelay: 0,
    dealerDelay: 0,
  });
  const order = ['10', '9', 'J', hand[0], up, '9', '8', 'Q', hand[1], '7', ...after];
  table.shoe = [...Array.from({ length: 100 }, () => card('7')), ...order.reverse().map(card)];
  table.startRound(5);
  table.playerAction('stand');
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (table.phase === 'settled') {
        resolve({ table, state: table.publicState() });
        return;
      }
      if (Date.now() - started > 3000) {
        reject(new Error(`macet di ${table.phase}`));
        return;
      }
      if (table.phase === 'qoder_turn' || table.phase === 'dealer_turn') {
        table.advance(table.nextActionAt ?? Date.now());
      }
      setTimeout(poll, 4);
    };
    poll();
  });
}

const seat4 = (state) => state.seats.find((seat) => seat.id === 'ai4');

test('ronde: Claude duduk di Seat 04, taruhan minimum, bermain setelah Prisma', async () => {
  const { state } = await play({ claude: ['10', '8'], up: '6' });
  const seat = seat4(state);
  assert.equal(seat.name, 'Claude');
  assert.equal(seat.lastBet, 5);
  assert.equal(seat.hands[0].status, 'stand');
  const turns = state.log.filter((e) => /Stand di/.test(e.text)).map((e) => e.seat).reverse();
  assert.deepEqual(turns, ['you', 'qoder', 'ai3', 'ai4']);
});

test('ronde: split lalu double setelah split', async () => {
  const { state } = await play({ claude: ['8', '8'], up: '6', after: ['3', '10', 'K', '10'] });
  const seat = seat4(state);
  assert.equal(seat.hands.length, 2);
  assert.equal(seat.hands[0].doubled, true);
  assert.equal(seat.wager, 15);
});

test('ronde: split Ace satu kartu per tangan', async () => {
  const { state } = await play({ claude: ['A', 'A'], up: '6', after: ['5', '9', '10'] });
  const { hands } = seat4(state);
  assert.equal(hands.length, 2);
  assert.ok(hands.every((hand) => hand.cards.length === 2 && hand.status === 'stand'));
});

test('ronde: tidak pernah lebih dari 4 tangan', async () => {
  const { state } = await play({ claude: ['8', '8'], up: '6', after: Array(12).fill('8') });
  assert.equal(seat4(state).hands.length, 4);
});

test('konteks Claude: tanpa kartu Qoder, hole card, atau runningCount', async () => {
  const contexts = [];
  const spy = {
    ...claudePlayer,
    decideAction: (ctx) => { contexts.push(ctx); return 'stand'; },
  };
  await play({ claude: ['10', '6'], up: '10', player: spy });
  const [ctx] = contexts;
  // Terlihat: You 10+9, Prisma J+Q. Kartu Qoder (9, 8) tidak ada.
  assert.deepEqual(ctx.seenCards.map((c) => c.rank).sort(), ['10', '9', 'J', 'Q']);
  assert.equal('runningCount' in ctx, false);
});
