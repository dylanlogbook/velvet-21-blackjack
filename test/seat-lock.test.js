import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_LOCKED_PATH,
  decryptBlob,
  encryptSource,
  loadQoderSeat,
  SEAT_LOCK_META,
} from '../src/seat-vault.js';

test('berkas Seat Qoder hanya berisi ciphertext AES-256-GCM tanpa plaintext', () => {
  const raw = fs.readFileSync(DEFAULT_LOCKED_PATH, 'utf8');
  const blob = JSON.parse(raw);
  assert.deepEqual(Object.keys(blob).sort(), ['alg', 'ct', 'format', 'iv', 'tag', 'v']);
  assert.equal(blob.format, SEAT_LOCK_META.format);
  assert.equal(blob.v, 1);
  assert.equal(blob.alg, 'aes-256-gcm');
  assert.equal(Buffer.from(blob.iv, 'base64').length, 12);
  assert.equal(Buffer.from(blob.tag, 'base64').length, 16);
  assert.ok(Buffer.from(blob.ct, 'base64').length > 1000);
  for (const needle of ['function', 'decideAction', 'decideBet', 'Q-EDGE', 'runningCount', 'trueCount']) {
    assert.equal(raw.includes(needle), false, `plaintext marker found: ${needle}`);
  }
});

test('Seat Qoder dapat didekripsi dan memenuhi kontrak API', () => {
  const seat = loadQoderSeat();
  assert.equal(seat.name, 'Qoder');
  assert.equal(typeof seat.engine, 'string');
  assert.ok(seat.engine.length > 0);
  assert.equal(seat.locked, true);

  for (const bankroll of [0, 4, 5, 25, 500, 1000, 1007.5, 5000]) {
    for (const tc of [-6, 0, 3, 8, 15]) {
      const bet = seat.decideBet({
        mode: 'bet',
        bankroll,
        minBet: 5,
        maxBet: 500,
        betStep: 5,
        runningCount: tc,
        unseenCards: 312,
        decksRemaining: 6,
        totalCards: 312,
        round: 1,
        lastBet: 0,
        lastNet: null,
        rules: { decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true },
      });
      if (bankroll < 5) {
        assert.equal(bet, 0);
      } else {
        assert.ok(Number.isInteger(bet), `bet harus bulat, dapat ${bet}`);
        assert.ok(bet >= 5 && bet <= Math.min(500, bankroll), `bet di luar batas: ${bet}`);
        assert.equal(bet % 5, 0);
      }
    }
  }
});

test('keputusan aksi selalu legal untuk berbagai bentuk tangan', () => {
  const seat = loadQoderSeat();
  const hands = [
    { cards: [{ rank: 'A', value: 11 }, { rank: 'A', value: 11 }], total: 12, soft: true, isPair: true },
    { cards: [{ rank: '8', value: 8 }, { rank: '8', value: 8 }], total: 16, soft: false, isPair: true },
    { cards: [{ rank: 'K', value: 10 }, { rank: 'Q', value: 10 }], total: 20, soft: false, isPair: true },
    { cards: [{ rank: 'A', value: 11 }, { rank: '7', value: 7 }], total: 18, soft: true, isPair: false },
    { cards: [{ rank: '10', value: 10 }, { rank: '6', value: 6 }], total: 16, soft: false, isPair: false },
    { cards: [{ rank: '5', value: 5 }, { rank: '6', value: 6 }], total: 11, soft: false, isPair: false },
    { cards: [{ rank: '2', value: 2 }, { rank: '3', value: 3 }, { rank: '4', value: 4 }], total: 9, soft: false, isPair: false },
  ];
  const upcards = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (const hand of hands) {
    for (const up of upcards) {
      for (const canDouble of [true, false]) {
        for (const canSplit of [true, false]) {
          for (const count of [-4, 0, 12]) {
            const unseen = 156;
            const ctx = {
              mode: 'action',
              bankroll: 500,
              bet: 25,
              hand: {
                ...hand,
                cardCount: hand.cards.length,
                isBlackjack: false,
                isSplit: false,
                splitAces: false,
                doubled: false,
              },
              dealerUp: { rank: up === 11 ? 'A' : String(up), value: up },
              canHit: true,
              canStand: true,
              canDouble,
              canSplit,
              handIndex: 0,
              handsCount: 1,
              maxHands: 4,
              runningCount: count,
              unseenCards: unseen,
              decksRemaining: unseen / 52,
              round: 1,
              rules: {
                decks: 6, blackjackPayout: 1.5, dealerStandsSoft17: true,
                doubleAfterSplit: true, maxHands: 4,
              },
            };
            const raw = seat.decideAction(ctx);
            const action = typeof raw === 'string' ? raw : raw?.action;
            assert.ok(['hit', 'stand', 'double', 'split'].includes(action), `aksi tidak dikenal: ${action}`);
            if (action === 'double') assert.equal(canDouble, true, 'double saat canDouble=false');
            if (action === 'split') assert.equal(canSplit, true, 'split saat canSplit=false');
          }
        }
      }
    }
  }
});

test('tampering ciphertext atau kunci salah membuat dekripsi gagal', () => {
  const key = crypto.randomBytes(32);
  const blob = encryptSource('(function(){ return {}; })()', key);
  const ok = decryptBlob(blob, key);
  assert.ok(ok.includes('return'));

  const tamperedCt = { ...blob, ct: Buffer.from(blob.ct, 'base64') };
  tamperedCt.ct[0] ^= 0xff;
  tamperedCt.ct = tamperedCt.ct.toString('base64');
  assert.throws(() => decryptBlob(tamperedCt, key), /kunci tidak cocok|diubah/);

  const wrongKey = crypto.randomBytes(32);
  assert.throws(() => decryptBlob(blob, wrongKey), /kunci tidak cocok|diubah/);

  const tamperedMeta = { ...blob, alg: 'aes-128-gcm' };
  assert.throws(() => decryptBlob(tamperedMeta, key), /tidak didukung/);
});

test('loadQoderSeat menolak berkas terkunci yang dimodifikasi', () => {
  const raw = JSON.parse(fs.readFileSync(DEFAULT_LOCKED_PATH, 'utf8'));
  const bytes = Buffer.from(raw.ct, 'base64');
  bytes[10] ^= 0x5a;
  raw.ct = bytes.toString('base64');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velvet21-lock-'));
  const tmpPath = path.join(dir, 'tampered.locked');
  fs.writeFileSync(tmpPath, JSON.stringify(raw));
  try {
    assert.throws(() => loadQoderSeat({ lockedPath: tmpPath }), /gagal dibuka/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tidak ada berkas sumber Seat Qoder di folder seats', () => {
  const seatDir = path.dirname(DEFAULT_LOCKED_PATH);
  const files = fs.readdirSync(seatDir);
  assert.deepEqual(files, ['qoder-seat.locked']);
});
