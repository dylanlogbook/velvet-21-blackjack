#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { DEFAULT_LOCKED_PATH, loadQoderSeat } from '../src/seat-vault.js';

const actions = ['hit', 'stand', 'double', 'split'];

function fail(message) {
  console.error(`VERIFIKASI GAGAL: ${message}`);
  process.exit(1);
}

let blob;
try {
  blob = JSON.parse(fs.readFileSync(DEFAULT_LOCKED_PATH, 'utf8'));
} catch {
  fail('berkas seat terkunci tidak dapat dibaca.');
}

const keys = Object.keys(blob).sort().join(',');
if (keys !== 'alg,ct,format,iv,tag,v') fail(`struktur berkas tidak terduga (${keys}).`);
if (blob.format !== 'qoder-seat.locked' || blob.alg !== 'aes-256-gcm') fail('format enkripsi tidak sesuai.');
if (typeof blob.ct !== 'string' || blob.ct.length < 100) fail('ciphertext kosong atau terlalu pendek.');

let seat;
try {
  seat = loadQoderSeat();
} catch (error) {
  fail(error.message);
}

if (seat.name !== 'Qoder') fail('nama seat tidak sesuai.');
if (typeof seat.engine !== 'string' || seat.engine.length === 0) fail('nama mesin tidak valid.');
if (seat.locked !== true) fail('seat tidak ditandai terkunci.');

const betContext = {
  mode: 'bet',
  bankroll: 1000,
  minBet: 5,
  maxBet: 500,
  betStep: 5,
  runningCount: 0,
  unseenCards: 312,
  decksRemaining: 6,
  totalCards: 312,
  round: 1,
  lastBet: 0,
  lastNet: null,
  rules: { decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true },
};
let bet;
try {
  bet = seat.decideBet(betContext);
} catch (error) {
  fail(error.message);
}
if (typeof bet !== 'number' || !Number.isFinite(bet) || bet < 5 || bet > 500 || bet % 5 !== 0) {
  fail('keputusan taruhan tidak valid.');
}

const decisionContexts = [
  {
    mode: 'action', bankroll: 1000, bet: 25,
    hand: { cards: [{ rank: 'A', value: 11 }, { rank: '7', value: 7 }], total: 18, soft: true, isPair: false, isBlackjack: false, cardCount: 2, isSplit: false, splitAces: false, doubled: false },
    dealerUp: { rank: '6', value: 6 },
    canHit: true, canStand: true, canDouble: true, canSplit: false,
    handIndex: 0, handsCount: 1, maxHands: 4, runningCount: 0, unseenCards: 300, decksRemaining: 300 / 52, round: 1,
    rules: { decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true, doubleAfterSplit: true, maxHands: 4 },
  },
  {
    mode: 'action', bankroll: 1000, bet: 25,
    hand: { cards: [{ rank: '8', value: 8 }, { rank: '8', value: 8 }], total: 16, soft: false, isPair: true, isBlackjack: false, cardCount: 2, isSplit: false, splitAces: false, doubled: false },
    dealerUp: { rank: '10', value: 10 },
    canHit: true, canStand: true, canDouble: true, canSplit: true,
    handIndex: 0, handsCount: 1, maxHands: 4, runningCount: 6, unseenCards: 156, decksRemaining: 3, round: 1,
    rules: { decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true, doubleAfterSplit: true, maxHands: 4 },
  },
  {
    mode: 'action', bankroll: 100, bet: 25,
    hand: { cards: [{ rank: '5', value: 5 }, { rank: '6', value: 6 }], total: 11, soft: false, isPair: false, isBlackjack: false, cardCount: 2, isSplit: false, splitAces: false, doubled: false },
    dealerUp: { rank: 'A', value: 11 },
    canHit: true, canStand: true, canDouble: false, canSplit: false,
    handIndex: 0, handsCount: 1, maxHands: 4, runningCount: -8, unseenCards: 104, decksRemaining: 2, round: 1,
    rules: { decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true, doubleAfterSplit: true, maxHands: 4 },
  },
];
for (const ctx of decisionContexts) {
  let decision;
  try {
    decision = seat.decideAction(ctx);
  } catch (error) {
    fail(error.message);
  }
  const action = typeof decision === 'string' ? decision : decision?.action;
  if (!actions.includes(action)) fail('keputusan aksi tidak valid.');
  if (action === 'double' && !ctx.canDouble) fail('mesin memilih double saat tidak diizinkan.');
  if (action === 'split' && !ctx.canSplit) fail('mesin memilih split saat tidak diizinkan.');
}

console.log('Seat Qoder terverifikasi.');
console.log(`  Berkas : ${path.relative(process.cwd(), DEFAULT_LOCKED_PATH)} (${fs.statSync(DEFAULT_LOCKED_PATH).size} byte, ciphertext AES-256-GCM)`);
console.log(`  Identitas: ${seat.name} / ${seat.engine} / locked=${seat.locked}`);
console.log('  Kontrak: decideBet OK, decideAction OK (3 skenario), tidak ada plaintext di berkas.');
