/**
 * Claude (Seat 04): "tenang di antara pilihan yang hampir setara".
 *
 * Untuk tiap aksi legal dihitung distribusi hasil bersih (-4..+4 kali taruhan),
 * bukan hanya rata-ratanya. Aksi yang EV-nya dalam `tolerance` dari EV terbaik
 * dianggap setara, lalu dipilih yang variansnya paling kecil.
 *
 * Modul murni: hanya memakai kartu yang diberikan pemanggil.
 * Pendekatan: komposisi shoe = 6 deck dikurangi kartu terlihat, dianggap tetap
 * selama satu keputusan; resplit tidak dimodelkan dalam perhitungan.
 */
export const DEFAULT_TOLERANCE = 0.02;

const DECKS = 6;
const ZERO = 4; // indeks payoff 0
const DEALER = [17, 18, 19, 20, 21, 22]; // 22 = bust

/** 'A' -> 1, J/Q/K -> 10. Kartu tersembunyi/diredaksi -> null. */
export function cardValue(card) {
  const rank = String((typeof card === 'object' && card ? card.rank : card) ?? '').toUpperCase();
  if (rank === 'A') return 1;
  if (['T', 'J', 'Q', 'K'].includes(rank)) return 10;
  const n = Number(rank);
  return Number.isInteger(n) && n >= 2 && n <= 10 ? n : null;
}

function shoeOdds(visible) {
  const count = Array.from({ length: 11 }, (_, v) => (v === 0 ? 0 : DECKS * (v === 10 ? 16 : 4)));
  for (const v of visible) if (v && count[v] > 0) count[v]--;
  const total = count.reduce((a, b) => a + b, 0);
  return count.map((n) => n / total);
}

const add = (hand, v) => ({ hard: hand.hard + v, ace: hand.ace || v === 1 });
const isSoft = (h) => h.ace && h.hard + 10 <= 21;
const total = (h) => (isSoft(h) ? h.hard + 10 : h.hard);
const handOf = (values) => values.reduce(add, { hard: 0, ace: false });

/** Distribusi akhir dealer (S17), dengan syarat peek sudah memastikan bukan blackjack. */
function dealerOdds(up, p) {
  const memo = new Map();
  const play = (hand) => {
    const t = total(hand);
    if (t >= 17) return DEALER.map((d) => (d === Math.min(t, 22) ? 1 : 0));
    const key = `${hand.hard}:${hand.ace}`;
    if (!memo.has(key)) {
      const out = DEALER.map(() => 0);
      for (let v = 1; v <= 10; v++) {
        if (!p[v]) continue;
        play(add(hand, v)).forEach((q, i) => (out[i] += p[v] * q));
      }
      memo.set(key, out);
    }
    return memo.get(key);
  };

  const banned = up === 1 ? 10 : up === 10 ? 1 : 0;
  const norm = 1 - (banned ? p[banned] : 0);
  const out = DEALER.map(() => 0);
  for (let v = 1; v <= 10; v++) {
    if (v === banned || !p[v]) continue;
    play(handOf([up, v])).forEach((q, i) => (out[i] += (p[v] / norm) * q));
  }
  return out;
}

// Sebuah "dist" = untuk tiap hasil dealer, peluang tiap payoff. Disimpan per hasil
// dealer agar dua tangan split (yang melawan dealer yang sama) tergabung benar.
const blank = () => DEALER.map(() => new Array(9).fill(0));

function settle(t, bet = 1) {
  const out = blank();
  DEALER.forEach((d, i) => {
    const sign = t > 21 ? -1 : d === 22 ? 1 : Math.sign(t - d);
    out[i][ZERO + sign * bet] = 1;
  });
  return out;
}

function mix(p, childFor) {
  const out = blank();
  for (let v = 1; v <= 10; v++) {
    if (!p[v]) continue;
    childFor(v).forEach((row, i) => row.forEach((q, k) => (out[i][k] += p[v] * q)));
  }
  return out;
}

/** Dua tangan independen bila hasil dealer diketahui: konvolusikan per baris. */
function twice(dist) {
  return dist.map((row) => {
    const out = new Array(9).fill(0);
    row.forEach((a, i) => row.forEach((b, j) => {
      if (a && b) out[i + j - ZERO] += a * b;
    }));
    return out;
  });
}

function summarize(dist, dealer) {
  let ev = 0, second = 0, pWin = 0, pPush = 0, pLoss = 0;
  dist.forEach((row, i) => row.forEach((q, k) => {
    const w = q * dealer[i];
    const pay = k - ZERO;
    ev += w * pay;
    second += w * pay * pay;
    if (pay > 0) pWin += w;
    else if (pay < 0) pLoss += w;
    else pPush += w;
  }));
  return { ev, variance: Math.max(0, second - ev * ev), pWin, pPush, pLoss };
}

/** Aturan khas Claude: saring yang hampir setara EV, lalu ambil yang paling stabil. */
function pick(options, tolerance) {
  const best = Math.max(...options.map((o) => o.ev));
  return options
    .filter((o) => o.ev >= best - tolerance)
    .sort((a, b) => a.variance - b.variance || b.ev - a.ev)[0];
}

function createSolver(p, dealer, tolerance) {
  const memo = new Map();
  const option = (action, dist) => ({ action, dist, ...summarize(dist, dealer) });

  const afterHit = (hand) => {
    const t = total(hand);
    if (t >= 21) return settle(t);
    const key = `${hand.hard}:${hand.ace}`;
    if (!memo.has(key)) {
      memo.set(key, pick([option('stand', settle(t)), option('hit', hit(hand))], tolerance).dist);
    }
    return memo.get(key);
  };

  const hit = (hand) => mix(p, (v) => afterHit(add(hand, v)));
  const double = (hand) => mix(p, (v) => settle(total(add(hand, v)), 2));

  // Satu tangan hasil split: terima kartu kedua, lalu main (DAS), Ace berhenti.
  const splitHand = (first) => mix(p, (v) => {
    const hand = handOf([first, v]);
    const t = total(hand);
    if (first === 1 || t === 21) return settle(t);
    return pick([
      option('stand', settle(t)),
      option('hit', hit(hand)),
      option('double', double(hand)),
    ], tolerance).dist;
  });

  return {
    evaluate(action, values) {
      const hand = handOf(values);
      if (action === 'stand') return option(action, settle(total(hand)));
      if (action === 'hit') return option(action, hit(hand));
      if (action === 'double') return option(action, double(hand));
      return option(action, twice(splitHand(values[0])));
    },
  };
}

/**
 * @param {object} view
 * @param {Array} view.cards        kartu tangan aktif Seat 04
 * @param {*}     view.dealerUpcard kartu terbuka dealer
 * @param {string[]} view.legalActions aksi legal dari server
 * @param {Array} [view.seenCards]  kartu terlihat LAIN (jangan ulangi cards/upcard)
 */
export function chooseClaudeAction({ cards, dealerUpcard, legalActions, seenCards = [] }, { tolerance = DEFAULT_TOLERANCE } = {}) {
  const legal = (legalActions ?? []).filter((a) => ['hit', 'stand', 'double', 'split'].includes(a));
  if (!legal.length) throw new Error('Claude: tidak ada aksi legal');
  const values = (cards ?? []).map(cardValue);
  const up = cardValue(dealerUpcard);
  if (values.length < 1 || values.includes(null) || up === null) {
    throw new Error('Claude: kartu sendiri atau upcard dealer tidak valid');
  }
  if (total(handOf(values)) >= 21 && legal.includes('stand')) {
    return { action: 'stand', options: [], reason: 'Total sudah 21 atau lebih.' };
  }

  const p = shoeOdds([...values, up, ...seenCards.map(cardValue)]);
  const solver = createSolver(p, dealerOdds(up, p), tolerance);
  const options = legal
    .filter((a) => a !== 'split' || (values.length === 2 && values[0] === values[1]))
    .map((a) => solver.evaluate(a, values));
  if (!options.length) throw new Error('Claude: aksi legal tidak cocok dengan tangan');

  const chosen = pick(options, tolerance);
  const top = options.reduce((a, b) => (b.ev > a.ev ? b : a));
  const reason = chosen === top
    ? `${chosen.action}: EV tertinggi (${chosen.ev.toFixed(3)}).`
    : `${chosen.action}: hanya ${(top.ev - chosen.ev).toFixed(3)} di bawah ${top.action}, ayunannya lebih kecil.`;

  return { action: chosen.action, reason, options: options.map(({ dist, ...rest }) => rest) };
}

/** Adapter konteks meja. Hanya field di bawah ini yang dibaca Claude. */
export function claudeDecideAction({ hand, dealerUp, canHit, canStand, canDouble, canSplit, seenCards = [] }) {
  const flags = { hit: canHit, stand: canStand, double: canDouble, split: canSplit };
  return chooseClaudeAction({
    cards: hand.cards,
    dealerUpcard: dealerUp,
    legalActions: Object.keys(flags).filter((action) => flags[action]),
    seenCards,
  }).action;
}

export const claudePlayer = Object.freeze({
  name: 'Claude',
  engine: 'Claude Steady',
  decideBet: ({ minBet }) => minBet,
  decideAction: claudeDecideAction,
});
