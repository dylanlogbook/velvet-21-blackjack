import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePrismaAction, prismaPlayer } from '../src/prisma-player.js';

import {
  Table,
  RULES,
  GameError,
  handValue,
  hiLoValue,
  isPair,
  SEAT_ORDER,
  roundMoney,
} from '../src/blackjack.js';

let testCardSerial = 0;

function mkCard(rank, suit = 'spades') {
  const value = rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(rank) ? 10 : Number(rank);
  testCardSerial += 1;
  return { id: `t${testCardSerial}`, rank, suit, value };
}

function makeAi({ bet = 5, action = () => 'stand' } = {}) {
  return {
    name: 'Qoder',
    engine: 'Test Engine',
    locked: false,
    decideBet: typeof bet === 'function' ? bet : () => bet,
    decideAction: typeof action === 'function' ? action : () => action,
  };
}

/**
 * Mengganti shoe dengan kartu filler + urutan kartu yang akan di-pop.
 * popOrder[0] adalah kartu pertama yang keluar (paling atas shoe).
 */
function rig(table, popOrder, { filler = 100, resetCount = true } = {}) {
  const bulk = Array.from({ length: filler }, () => mkCard('7', 'clubs'));
  table.shoe = [...bulk, ...popOrder.slice().reverse().map(([rank, suit]) => mkCard(rank, suit))];
  if (resetCount) table.runningCount = 0;
}

function dealOrder({ you, qoder, dealerUp, dealerHole, after = [] }) {
  return [you[0], qoder[0], dealerUp, you[1], qoder[1], dealerHole, ...after];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPhase(table, phase, timeout = 2500) {
  const started = Date.now();
  while (table.phase !== phase) {
    if (Date.now() - started > timeout) {
      throw new Error(`Timeout menunggu fase ${phase}; fase sekarang ${table.phase}`);
    }
    if (table.phase === 'qoder_turn' || table.phase === 'dealer_turn') {
      const due = table.nextActionAt == null ? Date.now() : table.nextActionAt;
      table.advance(due);
      continue;
    }
    await sleep(4);
  }
  return table.publicState();
}

function createTable(ai = makeAi(), extra = {}) {
  return new Table({ ai, aiDelay: 0, dealerDelay: 0, ...extra });
}

function seatOf(state, id) {
  return state.seats.find((seat) => seat.id === id);
}

test('Prisma memilih aksi legal berdasarkan nilai harapan dan pasangan', () => {
  const decide = (ranks, up, flags = {}) => {
    const cards = ranks.map((rank) => mkCard(rank));
    return choosePrismaAction({
      hand: { cards, ...handValue(cards), isPair: isPair(cards) },
      dealerUp: mkCard(up), canHit: true, canStand: true,
      canDouble: true, canSplit: true, ...flags,
    });
  };
  assert.equal(decide(['K', 'Q'], '6'), 'stand');
  assert.equal(decide(['5', '6'], '6'), 'double');
  assert.equal(decide(['10', '2'], '10'), 'hit');
  assert.equal(decide(['A', 'A'], '10'), 'split');
  assert.equal(decide(['8', '8'], '10', { canSplit: false, canDouble: false }), 'hit');
  assert.equal(prismaPlayer.decideBet({ minBet: 5 }), 5);
});

test('Seat 03 bermain setelah Qoder dan menyelesaikan split Ace', async () => {
  let qoderMoves = 0;
  const table = createTable(makeAi({ action: () => { qoderMoves += 1; return 'stand'; } }),
    { prisma: prismaPlayer });
  rig(table, [
    ['K'], ['9'], ['A'], ['10'], ['8'], ['7'], ['A'], ['7'], ['10'], ['9'],
  ]);
  table.startRound(5);
  table.playerAction('stand');
  const state = await waitForPhase(table, 'settled');
  const prisma = seatOf(state, 'ai3');
  assert.equal(qoderMoves, 1);
  assert.equal(prisma.name, 'Prisma');
  assert.equal(prisma.hands.length, 2);
  assert.equal(prisma.wager, 10);
  assert.ok(prisma.hands.every((hand) => hand.cards.length === 2 && hand.status === 'stand'));
  assert.ok(seatOf(state, 'qoder').hands[0].cards.every((card) => card.hidden));
  assert.equal(seatOf(state, 'ai4').active, false);
});

// ------------------------------------------------------------------ unit

test('handValue menghitung soft/hard ace dengan benar', () => {
  assert.deepEqual(handValue([mkCard('A'), mkCard('6')]), { total: 17, soft: true });
  assert.deepEqual(handValue([mkCard('A'), mkCard('6'), mkCard('10')]), { total: 17, soft: false });
  assert.deepEqual(handValue([mkCard('A'), mkCard('A')]), { total: 12, soft: true });
  assert.deepEqual(handValue([mkCard('A'), mkCard('A'), mkCard('9')]), { total: 21, soft: true });
  assert.deepEqual(handValue([mkCard('K'), mkCard('Q'), mkCard('5')]), { total: 25, soft: false });
});

test('hiLoValue dan isPair sesuai aturan', () => {
  assert.equal(hiLoValue(mkCard('2')), 1);
  assert.equal(hiLoValue(mkCard('6')), 1);
  assert.equal(hiLoValue(mkCard('7')), 0);
  assert.equal(hiLoValue(mkCard('9')), 0);
  assert.equal(hiLoValue(mkCard('10')), -1);
  assert.equal(hiLoValue(mkCard('K')), -1);
  assert.equal(hiLoValue(mkCard('A')), -1);
  assert.equal(isPair([mkCard('8'), mkCard('8')]), true);
  assert.equal(isPair([mkCard('K'), mkCard('Q')]), true);
  assert.equal(isPair([mkCard('A'), mkCard('2')]), false);
});

test('state awal punya 4 kursi: Kamu, Qoder, dan dua kursi kosong', () => {
  const table = createTable();
  const state = table.publicState();
  assert.equal(state.phase, 'betting');
  assert.equal(state.seats.length, 4);
  assert.deepEqual(state.seats.map((s) => s.id), SEAT_ORDER);
  assert.equal(seatOf(state, 'you').type, 'human');
  assert.equal(seatOf(state, 'you').bankroll, RULES.startBankroll);
  assert.equal(seatOf(state, 'qoder').name, 'Qoder');
  assert.equal(seatOf(state, 'qoder').type, 'ai');
  assert.equal(seatOf(state, 'qoder').active, true);
  assert.equal(seatOf(state, 'ai3').type, 'empty');
  assert.equal(seatOf(state, 'ai4').type, 'empty');
  assert.equal(seatOf(state, 'ai3').active, false);
  assert.equal(seatOf(state, 'ai3').bankroll, null);
  assert.equal(seatOf(state, 'ai4').hands.length, 0);
  assert.equal(state.shoe.remaining, 312);
  assert.equal(state.shoe.decks, 6);
});

// ------------------------------------------------------------------ betting & validation

test('validasi taruhan menolak nilai tidak sah', () => {
  const table = createTable();
  assert.throws(() => table.startRound(0), (err) => err.code === 'BET_TOO_LOW');
  assert.throws(() => table.startRound(7), (err) => err.code === 'INVALID_BET_STEP');
  assert.throws(() => table.startRound(505), (err) => err.code === 'BET_TOO_HIGH');
  assert.throws(() => table.startRound(1005), (err) => err.code === 'BET_TOO_HIGH');
  assert.throws(() => table.startRound('abc'), (err) => err.code === 'INVALID_BET');
  assert.equal(table.phase, 'betting');
});

test('saldo di bawah minimum bisa klaim chip komplimen', () => {
  const table = createTable();
  const you = table._seat('you');
  you.bankroll = 2.5;
  assert.throws(() => table.startRound(5), (err) => err.code === 'NO_FUNDS');
  table.grantComp();
  assert.equal(you.bankroll, 502.5);
  assert.throws(() => table.grantComp(), (err) => err.code === 'NOT_ELIGIBLE');
});

// ------------------------------------------------------------------ basic round flows

test('ronde stand: Kamu 19 vs Qoder 18 vs Dealer 17 — keduanya menang', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  table.startRound(25);
  let state = table.publicState();
  assert.equal(state.phase, 'player_turn');
  assert.equal(state.dealer.cards[1].hidden, true);
  assert.equal(state.dealer.total.partial, true);
  assert.equal(state.dealer.total.value, 10);
  assert.equal(seatOf(state, 'you').bankroll, 975);
  assert.equal(seatOf(state, 'qoder').bankroll, 995);

  state = table.playerAction('stand');
  assert.equal(state.phase, 'qoder_turn');
  state = await waitForPhase(table, 'settled');

  const you = seatOf(state, 'you');
  const qoder = seatOf(state, 'qoder');
  assert.equal(you.hands[0].result, 'win');
  assert.equal(you.hands[0].total.value, 19);
  assert.equal(you.net, 25);
  assert.equal(you.bankroll, 1025);
  assert.equal(qoder.hands[0].result, 'win');
  assert.equal(qoder.net, 5);
  assert.equal(qoder.bankroll, 1005);
  assert.equal(state.dealer.total.value, 17);
  assert.equal(state.dealer.holeRevealed, true);
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].you.net, 25);
  assert.equal(state.history[0].qoder.net, 5);
  assert.equal(table._seat('you').bankroll, 1025);
  assert.throws(() => table.playerAction('hit'), (err) => err.code === 'NOT_YOUR_TURN');
});

test('blackjack pemain membayar 3:2 dan giliran pemain dilewati otomatis', async () => {
  const table = createTable(makeAi({ bet: 25 }));
  rig(table, dealOrder({
    you: [['A', 'spades'], ['K', 'spades']],
    qoder: [['9', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
  }));
  const afterDeal = table.startRound(25);
  assert.notEqual(afterDeal.phase, 'player_turn');
  assert.equal(seatOf(afterDeal, 'you').hands[0].isNatural, true);
  const state = await waitForPhase(table, 'settled');
  const you = seatOf(state, 'you');
  assert.equal(you.hands[0].result, 'blackjack');
  assert.equal(you.hands[0].payout, roundMoney(25 * 2.5));
  assert.equal(you.net, 37.5);
  assert.equal(you.bankroll, 1037.5);
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'lose');
  assert.equal(seatOf(state, 'qoder').bankroll, 975);
  assert.equal(state.dealer.total.value, 17);
  assert.equal(state.history[0].you.result, 'win');
});

test('dealer blackjack langsung menyelesaikan ronde: BJ pemain push, lainnya kalah', () => {
  const table = createTable(makeAi({ bet: 10 }));
  rig(table, dealOrder({
    you: [['A', 'spades'], ['Q', 'hearts']],
    qoder: [['9', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['A', 'diamonds'],
    dealerHole: ['K', 'clubs'],
  }));
  const state = table.startRound(20);
  assert.equal(state.phase, 'settled');
  assert.equal(state.dealer.holeRevealed, true);
  assert.equal(state.dealer.total.value, 21);
  const you = seatOf(state, 'you');
  const qoder = seatOf(state, 'qoder');
  assert.equal(you.hands[0].result, 'push');
  assert.equal(you.net, 0);
  assert.equal(you.bankroll, 1000);
  assert.equal(qoder.hands[0].result, 'lose');
  assert.equal(qoder.net, -10);
  assert.equal(qoder.bankroll, 990);
  assert.equal(state.history[0].dealer.blackjack, true);
  assert.equal(state.activeSeatId, null);
});

test('dealer memeriksa kartu tertutup saat upcard 10 tanpa blackjack', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  const state = table.startRound(5);
  assert.equal(state.phase, 'player_turn');
  assert.equal(state.dealer.holeRevealed, false);
  assert.equal(state.dealer.cards[1].hidden, true);
  assert.ok(state.log.some((entry) => entry.text.includes('tidak ada blackjack')));
  table.playerAction('stand');
  await waitForPhase(table, 'settled');
});

test('dealer berdiri di soft 17 (S17)', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['7', 'hearts']],
    qoder: [['9', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['A', 'hearts'],
    dealerHole: ['6', 'clubs'],
    after: [['5', 'spades']],
  }));
  table.startRound(5);
  table.playerAction('stand');
  const state = await waitForPhase(table, 'settled');
  assert.equal(state.dealer.total.value, 17);
  assert.equal(state.dealer.cards.length, 2);
  assert.equal(seatOf(state, 'you').hands[0].result, 'push');
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'push');
  assert.equal(seatOf(state, 'you').hands[0].net, 0);
});

test('dealer menarik kartu sampai 17+ lalu menang', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['8', 'hearts']],
    qoder: [['10', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['6', 'hearts'],
    dealerHole: ['10', 'clubs'],
    after: [['5', 'spades']],
  }));
  table.startRound(5);
  table.playerAction('stand');
  const state = await waitForPhase(table, 'settled');
  assert.equal(state.dealer.total.value, 21);
  assert.equal(state.dealer.cards.length, 3);
  assert.equal(seatOf(state, 'you').hands[0].result, 'lose');
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'lose');
  assert.equal(seatOf(state, 'you').bankroll, 995);
});

test('dealer bust: semua tangan yang belum bust menang', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['8', 'hearts']],
    qoder: [['10', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['6', 'hearts'],
    dealerHole: ['10', 'clubs'],
    after: [['K', 'spades']],
  }));
  table.startRound(15);
  table.playerAction('stand');
  const state = await waitForPhase(table, 'settled');
  assert.equal(state.dealer.total.value, 26);
  assert.equal(seatOf(state, 'you').hands[0].result, 'win');
  assert.equal(seatOf(state, 'you').net, 15);
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'win');
  assert.equal(seatOf(state, 'qoder').net, 5);
  assert.equal(state.history[0].dealer.bust, true);
});

test('jika semua pemain bust, dealer tidak menarik kartu tambahan', async () => {
  const table = createTable(makeAi({ action: 'hit' }));
  rig(table, dealOrder({
    you: [['10', 'spades'], ['6', 'hearts']],
    qoder: [['10', 'clubs'], ['5', 'diamonds']],
    dealerUp: ['6', 'hearts'],
    dealerHole: ['10', 'clubs'],
    after: [['9', 'spades'], ['9', 'spades'], ['5', 'clubs'], ['7', 'hearts'], ['8', 'hearts']],
  }));
  table.startRound(5);
  table.playerAction('hit');
  const state = await waitForPhase(table, 'settled');
  assert.equal(seatOf(state, 'you').hands[0].status, 'bust');
  assert.equal(seatOf(state, 'qoder').hands[0].status, 'bust');
  assert.equal(state.dealer.total.value, 16);
  assert.equal(state.dealer.cards.length, 2);
  assert.equal(seatOf(state, 'you').net, -5);
  assert.equal(seatOf(state, 'qoder').net, -5);
});

// ------------------------------------------------------------------ hit / double / split

test('hit: pemain bisa bust dan giliran pindah ke Qoder', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['6', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['K', 'clubs']],
  }));
  table.startRound(10);
  let state = table.playerAction('hit');
  assert.equal(seatOf(state, 'you').hands[0].status, 'bust');
  assert.equal(seatOf(state, 'you').hands[0].total.value, 26);
  assert.equal(state.phase, 'qoder_turn');
  state = await waitForPhase(table, 'settled');
  assert.equal(seatOf(state, 'you').net, -10);
  assert.equal(seatOf(state, 'you').bankroll, 990);
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'win');
  assert.equal(seatOf(state, 'qoder').bankroll, 1005);
});

test('double down: taruhan ganda, satu kartu, lalu stand otomatis', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['6', 'spades'], ['5', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['10', 'clubs']],
  }));
  table.startRound(25);
  let state = table.publicState();
  assert.deepEqual(state.actions, { hit: true, stand: true, double: true, split: false });
  assert.equal(seatOf(state, 'you').bankroll, 975);
  state = table.playerAction('double');
  const you = seatOf(state, 'you');
  assert.equal(you.hands[0].doubled, true);
  assert.equal(you.hands[0].bet, 50);
  assert.equal(you.hands[0].total.value, 21);
  assert.equal(you.hands[0].status, 'stand');
  assert.equal(you.bankroll, 950);
  assert.equal(you.wager, 50);
  assert.equal(state.phase, 'qoder_turn');
  state = await waitForPhase(table, 'settled');
  const youAfter = seatOf(state, 'you');
  assert.equal(youAfter.hands[0].result, 'win');
  assert.equal(youAfter.hands[0].payout, 100);
  assert.equal(youAfter.net, 50);
  assert.equal(youAfter.bankroll, 1050);
});

test('double ditolak setelah hit (bukan dua kartu pertama)', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['5', 'spades'], ['4', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['2', 'clubs'], ['3', 'spades']],
  }));
  table.startRound(5);
  table.playerAction('hit');
  assert.throws(() => table.playerAction('double'), (err) => err.code === 'ACTION_NOT_ALLOWED');
  assert.equal(table.publicState().actions.double, false);
  table.playerAction('stand');
  await waitForPhase(table, 'settled');
});

test('split + double after split + multi-tangan', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['8', 'spades'], ['8', 'hearts']],
    qoder: [['9', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['6', 'hearts'],
    dealerHole: ['10', 'clubs'],
    after: [
      ['3', 'clubs'], ['9', 'diamonds'], // kartu split untuk tangan 1 & 2
      ['10', 'hearts'], // kartu double tangan 1
      ['9', 'spades'], // dealer draw → bust 25
    ],
  }));
  table.startRound(5);
  let state = table.playerAction('split');
  let you = seatOf(state, 'you');
  assert.equal(you.hands.length, 2);
  assert.deepEqual(you.hands[0].cards.map((c) => c.rank), ['8', '3']);
  assert.deepEqual(you.hands[1].cards.map((c) => c.rank), ['8', '9']);
  assert.equal(you.hands[0].isActive, true);
  assert.equal(you.hands[1].isActive, false);
  assert.equal(you.bankroll, 990);
  assert.equal(you.wager, 10);
  assert.equal(state.actions.double, true);
  assert.equal(state.actions.split, false);

  state = table.playerAction('double');
  you = seatOf(state, 'you');
  assert.equal(you.hands[0].bet, 10);
  assert.equal(you.hands[0].total.value, 21);
  assert.equal(you.hands[0].status, 'stand');
  assert.equal(you.hands[1].isActive, true);
  assert.equal(state.phase, 'player_turn');
  assert.equal(you.bankroll, 985);

  state = table.playerAction('stand');
  assert.equal(state.phase, 'qoder_turn');
  state = await waitForPhase(table, 'settled');
  you = seatOf(state, 'you');
  assert.equal(state.dealer.total.value, 25);
  assert.equal(you.hands.length, 2);
  assert.ok(you.hands.every((h) => h.result === 'win'));
  assert.equal(you.hands[0].payout, 20);
  assert.equal(you.hands[1].payout, 10);
  assert.equal(you.wager, 15);
  assert.equal(you.net, 15);
  assert.equal(you.bankroll, 1015);
});

test('split Ace: satu kartu per tangan, auto-stand, 21 hasil split bukan blackjack', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['A', 'spades'], ['A', 'hearts']],
    qoder: [['9', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
    after: [['5', 'clubs'], ['K', 'diamonds']],
  }));
  table.startRound(5);
  let state = table.playerAction('split');
  let you = seatOf(state, 'you');
  assert.equal(you.hands.length, 2);
  assert.equal(you.hands[0].splitAces, true);
  assert.equal(you.hands[0].cards.length, 2);
  assert.equal(you.hands[0].total.value, 16);
  assert.equal(you.hands[1].splitAces, true);
  assert.equal(you.hands[1].total.value, 21);
  assert.equal(you.hands[1].isNatural, false);
  assert.equal(you.hands[1].status, 'stand');
  assert.notEqual(state.phase, 'player_turn');
  state = await waitForPhase(table, 'settled');
  you = seatOf(state, 'you');
  assert.equal(you.hands[0].result, 'lose');
  assert.equal(you.hands[1].result, 'win');
  assert.equal(you.hands[1].payout, 10);
  assert.equal(you.hands[1].isNatural, false);
  assert.equal(you.wager, 10);
  assert.equal(you.net, 0);
  assert.equal(you.bankroll, 1000);
});

test('split ditolak jika saldo tidak cukup atau bukan pasangan', async () => {
  const table = createTable();
  table._seat('you').bankroll = 500;
  rig(table, dealOrder({
    you: [['K', 'spades'], ['Q', 'hearts']],
    qoder: [['9', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['2', 'spades']],
  }));
  table.startRound(500);
  const state = table.publicState();
  assert.equal(seatOf(state, 'you').hands[0].isNatural, false);
  assert.equal(state.actions.split, false); // saldo 500, tidak cukup untuk split 500
  assert.throws(() => table.playerAction('split'), (err) => err.code === 'ACTION_NOT_ALLOWED');
  table.playerAction('stand');
  await waitForPhase(table, 'settled');

  const table2 = createTable();
  rig(table2, dealOrder({
    you: [['K', 'spades'], ['Q', 'hearts']],
    qoder: [['9', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['2', 'spades']],
  }));
  table2.startRound(25);
  const s2 = table2.publicState();
  assert.equal(seatOf(s2, 'you').hands[0].total.value, 20);
  assert.equal(s2.actions.split, true); // K+Q = pasangan bernilai 10
  table2.playerAction('stand');
  await waitForPhase(table2, 'settled');
});

// ------------------------------------------------------------------ Qoder side

test('Qoder adalah pemain kedua: bertaruh sendiri, bertindak setelah Kamu, dan bisa double', async () => {
  let decisions = 0;
  const contexts = [];
  const table = createTable(makeAi({
    bet: 25,
    action: (ctx) => {
      decisions += 1;
      contexts.push(ctx);
      return { action: 'double' };
    },
  }));
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['6', 'clubs'], ['5', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
    after: [['10', 'spades']],
  }));
  let state = table.startRound(5);
  assert.equal(seatOf(state, 'qoder').lastBet, 25);
  assert.equal(seatOf(state, 'qoder').bankroll, 975);
  assert.equal(state.phase, 'player_turn');
  state = table.playerAction('stand');
  assert.equal(state.phase, 'qoder_turn');
  // Belum ada keputusan sebelum delay selesai.
  assert.equal(decisions, 0);
  state = await waitForPhase(table, 'settled');
  assert.equal(decisions, 1);
  assert.equal(contexts[0].mode, 'action');
  assert.equal(contexts[0].hand.total, 11);
  assert.equal(contexts[0].canDouble, true);
  assert.equal(contexts[0].dealerUp.rank, '10');
  assert.equal(seatOf(state, 'qoder').hands[0].doubled, true);
  assert.equal(seatOf(state, 'qoder').hands[0].total.value, 21);
  assert.equal(seatOf(state, 'qoder').net, 50);
  assert.equal(seatOf(state, 'qoder').bankroll, 1050);
});

test('konteks Qoder tidak pernah memuat kartu tertutup dealer dan menghitung kartu terlihat dengan benar', async () => {
  const seenContexts = [];
  const table = createTable(makeAi({
    bet: (ctx) => {
      seenContexts.push({ type: 'bet', ...ctx });
      return 5;
    },
    action: (ctx) => {
      seenContexts.push({ type: 'action', ...ctx });
      return 'stand';
    },
  }));
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['6', 'clubs'],
  }));
  let state = table.startRound(5);
  const betCtx = seenContexts.find((c) => c.type === 'bet');
  assert.ok(betCtx);
  assert.equal(betCtx.runningCount, 0);
  assert.equal(betCtx.unseenCards, 106);
  assert.equal(betCtx.bankroll, 1000);

  state = table.playerAction('stand');
  await waitForPhase(table, 'settled');
  const actionCtx = seenContexts.find((c) => c.type === 'action');
  assert.ok(actionCtx);
  // Terlihat: 10,10,10,9,7 -> -1-1-1+0+0 = -3. Hole 6 belum dihitung.
  assert.equal(actionCtx.runningCount, -3);
  const publicBeforeSettle = table.publicState();
  assert.equal(publicBeforeSettle.dealer.holeRevealed, true);
  assert.equal(actionCtx.unseenCards, 100 + 1);
  assert.deepEqual(actionCtx.dealerUp, { rank: '10', value: 10 });
  const serialized = JSON.stringify(actionCtx);
  assert.equal(serialized.includes('"suit"'), false);
  assert.equal(serialized.includes('hole'), false);
  assert.equal('deck' in actionCtx, false);
  // Setelah dealer membuka hole 6, running count naik +1 menjadi -2.
  assert.equal(table.runningCount, -2);
});

test('kartu Qoder selalu tersembunyi di state publik dan log, hanya aksi dan total yang tampak', async () => {
  let steps = 0;
  const table = createTable(makeAi({
    bet: 5,
    action: () => {
      steps += 1;
      return steps === 1 ? 'hit' : 'stand';
    },
  }));
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['6', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
    after: [['2', 'spades']],
  }));
  let state = table.startRound(5);
  const qoderBefore = seatOf(state, 'qoder').hands[0];
  assert.deepEqual(qoderBefore.cards, [{ hidden: true }, { hidden: true }]);
  assert.equal(qoderBefore.total.value, 16);
  assert.equal(seatOf(state, 'you').hands[0].cards[0].rank, '10'); // kartu pemain tetap terlihat

  state = table.playerAction('stand');
  assert.equal(JSON.stringify(seatOf(state, 'qoder')).includes('"rank"'), false);
  state = await waitForPhase(table, 'settled');

  const qoderAfter = seatOf(state, 'qoder').hands[0];
  assert.deepEqual(qoderAfter.cards, [{ hidden: true }, { hidden: true }, { hidden: true }]);
  assert.equal(qoderAfter.total.value, 18);
  assert.equal(qoderAfter.result, 'win');
  assert.equal(JSON.stringify(seatOf(state, 'qoder')).includes('"rank"'), false);
  assert.equal(JSON.stringify(state.log).includes('2♠'), false);
  assert.equal(JSON.stringify(state.log).includes('10♣'), false);

  const qoderLogs = state.log.filter((entry) => entry.seat === 'qoder').map((entry) => entry.text).join(' | ');
  assert.match(qoderLogs, /Qoder: Hit → total 18\./);
  assert.match(qoderLogs, /Qoder: Stand di 18\./);
  assert.equal(qoderLogs.includes('♣'), false);
  assert.equal(qoderLogs.includes('♠'), false);

  // Mesin internal tetap memegang kartu asli untuk menghitung nilai & keputusan.
  assert.deepEqual(table._seat('qoder').hands[0].cards.map((card) => card.rank), ['10', '6', '2']);
});

test('Qoder fallback aman saat algoritma error atau mengembalikan aksi ilegal', async () => {
  const table = createTable(makeAi({
    bet: () => {
      throw new Error('boom');
    },
    action: () => 'split',
  }));
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
  }));
  let state = table.startRound(5);
  assert.equal(seatOf(state, 'qoder').lastBet, 5);
  table.playerAction('stand');
  state = await waitForPhase(table, 'settled');
  assert.equal(seatOf(state, 'qoder').hands[0].status, 'stand');
  assert.equal(seatOf(state, 'qoder').hands[0].total.value, 18);
});

test('Qoder mendapat modal komplimen jika saldonya di bawah taruhan minimum', () => {
  const table = createTable();
  table._seat('qoder').bankroll = 2.5;
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  const state = table.startRound(5);
  const qoder = seatOf(state, 'qoder');
  assert.equal(qoder.bankroll, 497.5); // 2.5 + 500 - 5
  assert.equal(qoder.lastBet, 5);
  table.playerAction('stand');
  return waitForPhase(table, 'settled');
});

// ------------------------------------------------------------------ shoe, count & multi-round

test('shuffle ulang terjadi sebelum ronde saat kartu tersisa di bawah cut card', () => {
  const betContexts = [];
  const table = createTable(makeAi({
    bet: (ctx) => {
      betContexts.push(ctx);
      return 5;
    },
  }));
  const firstSerial = table.publicState().shoe.shoeSerial;
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }), { filler: 70 }); // total shoe sebelum ronde < 78 → harus shuffle
  table.runningCount = 7; // seharusnya di-reset oleh shuffle
  table.startRound(5);
  const state = table.publicState();
  assert.equal(state.shoe.shoeSerial, firstSerial + 1);
  assert.equal(betContexts.length, 1);
  assert.equal(betContexts[0].runningCount, 0);
  assert.equal(betContexts[0].unseenCards, 312);
  assert.equal(state.shoe.remaining, 312 - 6);
  assert.ok(state.log.some((entry) => entry.text.includes('Shoe diacak ulang')));
  if (table.phase === 'player_turn') table.playerAction('stand');
  return waitForPhase(table, 'settled');
});

test('alur multi-ronde: selesai → prepare → ronde baru, riwayat dan saldo terbawa', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  table.startRound(5);
  table.playerAction('stand');
  let state = await waitForPhase(table, 'settled');
  assert.equal(state.round, 1);
  assert.equal(seatOf(state, 'you').bankroll, 1005);

  state = table.prepareNextRound();
  assert.equal(state.phase, 'betting');
  assert.equal(state.seats.every((s) => s.hands.length === 0), true);
  assert.equal(state.dealer.cards.length, 0);
  assert.equal(state.history.length, 1);
  assert.equal(seatOf(state, 'you').bankroll, 1005);

  rig(table, dealOrder({
    you: [['10', 'spades'], ['7', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['9', 'clubs'],
  }));
  state = table.startRound(10);
  assert.equal(state.round, 2);
  assert.equal(state.log.some((entry) => entry.round === 1 && entry.text.startsWith('Kamu:')), true);
  table.playerAction('stand');
  state = await waitForPhase(table, 'settled');
  assert.equal(state.history.length, 2);
  assert.equal(state.history[0].round, 2);
  assert.equal(state.history[1].round, 1);
  assert.equal(seatOf(state, 'you').hands[0].result, 'lose');
  assert.equal(seatOf(state, 'you').bankroll, 995);
});

test('startRound dari fase settled otomatis membersihkan meja', async () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  table.startRound(5);
  table.playerAction('stand');
  await waitForPhase(table, 'settled');
  rig(table, dealOrder({
    you: [['10', 'spades'], ['7', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['9', 'clubs'],
  }));
  const state = table.startRound(5);
  assert.equal(state.round, 2);
  assert.equal(state.phase, 'player_turn');
  assert.equal(state.seats.find((s) => s.id === 'you').lastAction, null);
});

test('advance menghormati nextActionAt untuk Qoder dan dealer tanpa timer proses', async () => {
  const table = new Table({
    ai: makeAi({ bet: 5, action: 'stand' }),
    aiDelay: 500,
    dealerDelay: 300,
  });
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
  }));
  table.startRound(5, 1000);
  assert.equal(table.phase, 'player_turn');
  assert.equal(table.nextActionAt, null);
  table.playerAction('stand', 2000);
  assert.equal(table.phase, 'qoder_turn');
  assert.equal(table.nextActionAt, 2500);

  // Belum jatuh tempo: tidak ada perubahan.
  assert.equal(table.advance(2499), false);
  assert.equal(table.phase, 'qoder_turn');

  // Qoder jatuh tempo → stand, lalu dealer membuka hole card dan menunggu 300ms.
  assert.equal(table.advance(2500), true);
  assert.equal(table.phase, 'dealer_turn');
  assert.equal(table.dealer.holeRevealed, true);
  assert.equal(table.nextActionAt, 2800);
  assert.equal(table.advance(2799), false);
  assert.equal(table.phase, 'dealer_turn');

  // Dealer jatuh tempo → total 17, ronde selesai.
  assert.equal(table.advance(2800), true);
  assert.equal(table.phase, 'settled');
  assert.equal(table.nextActionAt, null);
  const state = table.publicState();
  assert.equal(seatOf(state, 'you').net, 5);
  assert.equal(seatOf(state, 'qoder').net, 0);
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'push');
  assert.deepEqual(seatOf(state, 'qoder').hands[0].cards, [{ hidden: true }, { hidden: true }]);
  // Memanggil advance lagi setelah settled tidak mengubah apa pun.
  assert.equal(table.advance(999999), false);
});

test('snapshot JSON dapat dipulihkan di instance baru dan melanjutkan ronde dengan benar', async () => {
  const firstAi = makeAi({ bet: 5, action: 'stand' });
  const table = createTable(firstAi);
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['7', 'diamonds']],
    dealerUp: ['9', 'hearts'],
    dealerHole: ['8', 'clubs'],
  }));
  table.startRound(5, 1000);
  table.playerAction('stand', 1100);
  assert.equal(table.phase, 'qoder_turn');

  const snapshotJson = JSON.stringify(table.toSnapshot());
  assert.ok(snapshotJson.includes('"nextActionAt":1100'));
  const restored = new Table({
    ai: makeAi({ bet: 5, action: 'stand' }),
    snapshot: JSON.parse(snapshotJson),
    aiDelay: 0,
    dealerDelay: 0,
  });
  assert.equal(restored.phase, 'qoder_turn');
  assert.equal(restored.round, 1);
  assert.equal(restored._seat('qoder').hands[0].cards.length, 2); // kartu asli tetap di state internal
  assert.equal(JSON.stringify(restored.publicState().seats.find((s) => s.id === 'qoder')).includes('"rank"'), false);

  restored.advance(restored.nextActionAt ?? 1100);
  assert.equal(restored.phase, 'settled');
  const state = restored.publicState();
  assert.equal(seatOf(state, 'you').bankroll, 1005);
  assert.equal(seatOf(state, 'qoder').bankroll, 1000);
  assert.equal(seatOf(state, 'qoder').hands[0].result, 'push');
  assert.equal(seatOf(state, 'you').hands[0].result, 'win');
  assert.equal(state.history.length, 1);
});

test('prepareNextRound ditolak saat ronde masih berjalan', () => {
  const table = createTable();
  rig(table, dealOrder({
    you: [['10', 'spades'], ['9', 'hearts']],
    qoder: [['10', 'clubs'], ['8', 'diamonds']],
    dealerUp: ['10', 'hearts'],
    dealerHole: ['7', 'clubs'],
  }));
  table.startRound(5);
  assert.throws(() => table.prepareNextRound(), (err) => err instanceof GameError && err.code === 'ROUND_ACTIVE');
  table.playerAction('stand');
  return waitForPhase(table, 'settled');
});
