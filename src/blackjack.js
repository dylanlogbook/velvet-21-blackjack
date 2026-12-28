import crypto from 'node:crypto';

export const RULES = Object.freeze({
  decks: 6,
  startBankroll: 1000,
  minBet: 5,
  maxBet: 500,
  betStep: 5,
  cutCard: 78,
  maxHands: 4,
  blackjackPayout: 1.5,
  dealerStandsSoft17: true,
  doubleAfterSplit: true,
  compAmount: 500,
});

const RANK_DEFS = [
  ['2', 2], ['3', 3], ['4', 4], ['5', 5], ['6', 6], ['7', 7], ['8', 8],
  ['9', 9], ['10', 10], ['J', 10], ['Q', 10], ['K', 10], ['A', 11],
];
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
const SUIT_SYMBOLS = { spades: '♠', hearts: '♥', diamonds: '♦', clubs: '♣' };
export const SEAT_ORDER = ['you', 'qoder', 'ai3', 'ai4'];

let cardSerial = 0;

export class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'GameError';
    this.status = status;
    this.code = code;
  }
}

export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatMoney(value) {
  const rounded = roundMoney(Math.abs(value));
  const fixed = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  const [whole, decimals] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimals ? `${grouped}.${decimals}` : grouped;
}

export function cardLabel(card) {
  return `${card.rank}${SUIT_SYMBOLS[card.suit] ?? ''}`;
}

export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    total += card.value;
    if (card.value === 11) aces += 1;
  }
  let softAces = aces;
  while (total > 21 && softAces > 0) {
    total -= 10;
    softAces -= 1;
  }
  return { total, soft: softAces > 0 };
}

export function hiLoValue(card) {
  if (card.value >= 2 && card.value <= 6) return 1;
  if (card.value >= 10) return -1;
  return 0;
}

export function isPair(cards) {
  return cards.length === 2 && cards[0].value === cards[1].value;
}

function buildShoe(decks) {
  const shoe = [];
  for (let d = 0; d < decks; d += 1) {
    for (const suit of SUITS) {
      for (const [rank, value] of RANK_DEFS) {
        cardSerial += 1;
        shoe.push({ id: `c${cardSerial}`, rank, suit, value });
      }
    }
  }
  for (let i = shoe.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

function validateUserBet(rawBet, bankroll, rules) {
  const bet = Number(rawBet);
  if (!Number.isFinite(bet)) {
    throw new GameError(400, 'INVALID_BET', 'Taruhan tidak valid.');
  }
  if (!Number.isInteger(bet)) {
    throw new GameError(400, 'INVALID_BET', 'Taruhan harus berupa angka bulat.');
  }
  if (bet < rules.minBet) {
    throw new GameError(400, 'BET_TOO_LOW', `Taruhan minimum $${rules.minBet}.`);
  }
  if (bet > rules.maxBet) {
    throw new GameError(400, 'BET_TOO_HIGH', `Taruhan maksimum $${rules.maxBet}.`);
  }
  if (bet % rules.betStep !== 0) {
    throw new GameError(400, 'INVALID_BET_STEP', `Taruhan harus kelipatan $${rules.betStep}.`);
  }
  if (bankroll < rules.minBet) {
    throw new GameError(409, 'NO_FUNDS', 'Saldo kamu di bawah taruhan minimum. Klaim chip komplimen dulu.');
  }
  if (bet > bankroll) {
    throw new GameError(409, 'INSUFFICIENT_FUNDS', 'Saldo kamu tidak cukup untuk taruhan itu.');
  }
  return bet;
}

function normalizeAiBet(raw, bankroll, rules) {
  const maxAffordable = Math.min(
    rules.maxBet,
    Math.floor((bankroll + 1e-9) / rules.betStep) * rules.betStep,
  );
  if (maxAffordable < rules.minBet) return 0;
  let value = raw;
  if (value && typeof value === 'object') value = value.bet ?? value.amount ?? value.wager;
  let bet = Number(value);
  if (!Number.isFinite(bet)) bet = rules.minBet;
  bet = Math.floor(bet / rules.betStep) * rules.betStep;
  if (bet < rules.minBet) bet = rules.minBet;
  if (bet > maxAffordable) bet = maxAffordable;
  return bet;
}

function normalizeAiAction(raw) {
  let value = raw;
  if (value && typeof value === 'object') value = value.action ?? value.type ?? value.move;
  if (typeof value !== 'string') return null;
  const action = value.trim().toLowerCase();
  return ['hit', 'stand', 'double', 'split'].includes(action) ? action : null;
}

function createSeats(aiInfo) {
  return [
    {
      id: 'you',
      seatNo: 1,
      name: 'Kamu',
      type: 'human',
      active: true,
      bankroll: RULES.startBankroll,
      lastBet: 0,
      bet: 0,
      wager: 0,
      hands: [],
      result: null,
      net: 0,
      payout: 0,
      lastAction: null,
      lastNet: null,
      engine: null,
      locked: false,
    },
    {
      id: 'qoder',
      seatNo: 2,
      name: aiInfo.name || 'Qoder',
      type: 'ai',
      active: true,
      bankroll: RULES.startBankroll,
      lastBet: 0,
      bet: 0,
      wager: 0,
      hands: [],
      result: null,
      net: 0,
      payout: 0,
      lastAction: null,
      lastNet: null,
      engine: aiInfo.engine || 'Q-EDGE',
      locked: aiInfo.locked !== false,
    },
    {
      id: 'ai3',
      seatNo: 3,
      name: 'AI 03',
      type: 'empty',
      active: false,
      bankroll: null,
      lastBet: 0,
      bet: 0,
      wager: 0,
      hands: [],
      result: null,
      net: 0,
      payout: 0,
      lastAction: null,
      lastNet: null,
      engine: null,
      locked: false,
    },
    {
      id: 'ai4',
      seatNo: 4,
      name: 'AI 04',
      type: 'empty',
      active: false,
      bankroll: null,
      lastBet: 0,
      bet: 0,
      wager: 0,
      hands: [],
      result: null,
      net: 0,
      payout: 0,
      lastAction: null,
      lastNet: null,
      engine: null,
      locked: false,
    },
  ];
}

const defaultAi = {
  name: 'Qoder',
  engine: 'Q-EDGE',
  decideBet: () => RULES.minBet,
  decideAction: ({ hand, canHit, canStand }) => {
    if (canHit && (hand.total < 17 || (hand.soft && hand.total < 18))) return 'hit';
    return canStand ? 'stand' : 'hit';
  },
};

export class Table {
  constructor(options = {}) {
    this.ai = options.ai || defaultAi;
    this.prisma = options.prisma || null;
    this.claude = options.claude || null;
    this.onChange = typeof options.onChange === 'function' ? options.onChange : () => {};

    if (options.snapshot) {
      this._hydrate(options.snapshot, options);
      return;
    }

    this.rules = { ...RULES, ...(options.rules || {}) };
    this.aiDelay = Number.isFinite(options.aiDelay) ? options.aiDelay : 900;
    this.dealerDelay = Number.isFinite(options.dealerDelay) ? options.dealerDelay : 700;
    this.seats = createSeats(this.ai);
    for (const [seatId, player] of [['ai3', this.prisma], ['ai4', this.claude]]) {
      if (!player) continue;
      Object.assign(this._seat(seatId), {
        name: player.name,
        engine: player.engine,
        type: 'ai',
        active: true,
        bankroll: this.rules.startBankroll,
      });
    }
    this.phase = 'betting';
    this.round = 0;
    this.activeSeatId = null;
    this.activeHandIndex = null;
    this.dealer = { cards: [], holeRevealed: false };
    this.shoe = [];
    this.shoeSerial = 0;
    this.runningCount = 0;
    this.log = [];
    this.logSeq = 0;
    this.handSeq = 0;
    this.history = [];
    this.revision = 0;
    this.nextActionAt = null;

    this._newShoe(false);
    this._log('Meja Velvet 21 dibuka. Shoe 6 deck telah diacak.', 'info', 'dealer');
  }

  // ---------------------------------------------------------------- snapshot

  _hydrate(snapshot, options = {}) {
    this.rules = { ...RULES, ...(snapshot.rules || {}) };
    this.aiDelay = Number.isFinite(options.aiDelay)
      ? options.aiDelay
      : (Number.isFinite(snapshot.aiDelay) ? snapshot.aiDelay : 900);
    this.dealerDelay = Number.isFinite(options.dealerDelay)
      ? options.dealerDelay
      : (Number.isFinite(snapshot.dealerDelay) ? snapshot.dealerDelay : 700);
    this.seats = snapshot.seats;
    this.phase = snapshot.phase || 'betting';
    this.round = Number.isFinite(snapshot.round) ? snapshot.round : 0;
    this.activeSeatId = snapshot.activeSeatId ?? null;
    this.activeHandIndex = snapshot.activeHandIndex ?? null;
    this.dealer = snapshot.dealer || { cards: [], holeRevealed: false };
    this.shoe = Array.isArray(snapshot.shoe) ? snapshot.shoe : [];
    this.shoeSerial = Number.isFinite(snapshot.shoeSerial) ? snapshot.shoeSerial : 0;
    this.runningCount = Number.isFinite(snapshot.runningCount) ? snapshot.runningCount : 0;
    this.log = Array.isArray(snapshot.log) ? snapshot.log : [];
    this.logSeq = Number.isFinite(snapshot.logSeq) ? snapshot.logSeq : 0;
    this.handSeq = Number.isFinite(snapshot.handSeq) ? snapshot.handSeq : 0;
    this.history = Array.isArray(snapshot.history) ? snapshot.history : [];
    this.revision = Number.isFinite(snapshot.revision) ? snapshot.revision : 0;
    this.nextActionAt = Number.isFinite(snapshot.nextActionAt) ? snapshot.nextActionAt : null;
  }

  toSnapshot() {
    return {
      v: 1,
      rules: { ...this.rules },
      aiDelay: this.aiDelay,
      dealerDelay: this.dealerDelay,
      seats: this.seats,
      phase: this.phase,
      round: this.round,
      activeSeatId: this.activeSeatId,
      activeHandIndex: this.activeHandIndex,
      dealer: this.dealer,
      shoe: this.shoe,
      shoeSerial: this.shoeSerial,
      runningCount: this.runningCount,
      log: this.log,
      logSeq: this.logSeq,
      handSeq: this.handSeq,
      history: this.history,
      revision: this.revision,
      nextActionAt: this.nextActionAt,
    };
  }

  // ---------------------------------------------------------------- helpers

  _seat(id) {
    return this.seats.find((seat) => seat.id === id) || null;
  }

  _newShoe(announce = true) {
    this.shoe = buildShoe(this.rules.decks);
    this.shoeSerial += 1;
    this.runningCount = 0;
    if (announce) {
      this._log('Shoe 6 deck diacak ulang. Penghitung kembali ke nol.', 'info', 'dealer');
    }
  }

  _log(text, tone = 'neutral', seat = null) {
    this.logSeq += 1;
    this.log.unshift({
      id: `l${this.logSeq}`,
      round: this.round,
      ts: Date.now(),
      text,
      tone,
      seat,
    });
    if (this.log.length > 60) this.log.length = 60;
  }

  _drawCard() {
    if (this.shoe.length === 0) {
      this._newShoe(false);
    }
    return this.shoe.pop();
  }

  _countVisible(card) {
    this.runningCount += hiLoValue(card);
  }

  _drawVisibleCard() {
    const card = this._drawCard();
    this._countVisible(card);
    return card;
  }

  _makeHand({ cards = [], bet, isSplit = false, splitAces = false } = {}) {
    this.handSeq += 1;
    return {
      id: `h${this.handSeq}`,
      cards,
      bet,
      status: 'active',
      isNatural: false,
      isSplit,
      splitAces,
      doubled: false,
      result: null,
      payout: 0,
      net: 0,
    };
  }

  _seatLabel(seat) {
    return seat.id === 'you' ? 'Kamu' : seat.name;
  }

  _clearForBetting() {
    this.nextActionAt = null;
    this.phase = 'betting';
    this.activeSeatId = null;
    this.activeHandIndex = null;
    this.dealer = { cards: [], holeRevealed: false };
    for (const seat of this.seats) {
      seat.hands = [];
      seat.bet = 0;
      seat.wager = 0;
      seat.result = null;
      seat.net = 0;
      seat.payout = 0;
      seat.lastAction = null;
    }
  }

  _legalActions(seat, hand) {
    const none = { hit: false, stand: false, double: false, split: false };
    if (!seat || !hand || hand.status !== 'active' || hand.isNatural || hand.splitAces) {
      return none;
    }
    const funds = seat.bankroll + 1e-9;
    const canDouble = hand.cards.length === 2
      && (!hand.isSplit || this.rules.doubleAfterSplit)
      && funds >= hand.bet;
    const canSplit = hand.cards.length === 2
      && isPair(hand.cards)
      && seat.hands.length < this.rules.maxHands
      && funds >= hand.bet;
    return { hit: true, stand: true, double: canDouble, split: canSplit };
  }

  _activeHand() {
    const seat = this._seat(this.activeSeatId);
    if (!seat) return { seat: null, hand: null };
    return { seat, hand: seat.hands[this.activeHandIndex] || null };
  }

  // ---------------------------------------------------------------- public API

  publicState() {
    const totalCards = this.rules.decks * 52;
    const remaining = this.shoe.length;
    const dealerHasCards = this.dealer.cards.length > 0;
    const visibleDealerCards = this.dealer.holeRevealed
      ? this.dealer.cards
      : this.dealer.cards.slice(0, 1);
    let dealerTotal = null;
    if (dealerHasCards) {
      const value = handValue(visibleDealerCards);
      dealerTotal = {
        value: value.total,
        soft: value.soft,
        partial: !this.dealer.holeRevealed && this.dealer.cards.length > 1,
      };
    }

    let actions = null;
    if (this.phase === 'player_turn' && this.activeSeatId === 'you') {
      const { seat, hand } = this._activeHand();
      if (seat && hand) actions = this._legalActions(seat, hand);
    }

    return {
      rev: this.revision,
      phase: this.phase,
      round: this.round,
      activeSeatId: this.activeSeatId,
      activeHandIndex: this.activeHandIndex,
      rules: { ...this.rules },
      dealer: {
        cards: this.dealer.cards.map((card, index) => {
          if (index === 1 && !this.dealer.holeRevealed) return { hidden: true };
          return { ...card };
        }),
        total: dealerTotal,
        holeRevealed: this.dealer.holeRevealed,
      },
      seats: this.seats.map((seat) => ({
        id: seat.id,
        seatNo: seat.seatNo,
        name: seat.name,
        type: seat.type,
        active: seat.active,
        locked: seat.locked,
        engine: seat.engine,
        bankroll: seat.bankroll,
        lastBet: seat.lastBet,
        bet: seat.bet,
        wager: seat.wager,
        result: seat.result,
        net: seat.net,
        payout: seat.payout,
        lastAction: seat.lastAction,
        hands: seat.hands.map((hand) => {
          const value = handValue(hand.cards);
          return {
            id: hand.id,
            cards: seat.id === 'qoder'
              ? hand.cards.map(() => ({ hidden: true }))
              : hand.cards.map((card) => ({ ...card })),
            total: { value: value.total, soft: value.soft },
            bet: hand.bet,
            status: hand.status,
            isNatural: hand.isNatural,
            isSplit: hand.isSplit,
            splitAces: seat.id === 'qoder' ? false : hand.splitAces,
            doubled: hand.doubled,
            result: hand.result,
            payout: hand.payout,
            net: hand.net,
            isActive: this.activeSeatId === seat.id && this.activeHandIndex === seat.hands.indexOf(hand),
          };
        }),
      })),
      actions,
      shoe: {
        decks: this.rules.decks,
        totalCards,
        remaining,
        used: totalCards - remaining,
        penetration: Math.min(1, (totalCards - remaining) / totalCards),
        cutCard: this.rules.cutCard,
        needsShuffle: remaining < this.rules.cutCard,
        shoeSerial: this.shoeSerial,
      },
      log: this.log.slice(0, 36),
      history: this.history.slice(0, 12),
      updatedAt: Date.now(),
    };
  }

  prepareNextRound(options = {}) {
    if (this.phase === 'settled') {
      this._clearForBetting();
      if (!options.noEmit) this._emit();
      return this.publicState();
    }
    if (this.phase === 'betting') return this.publicState();
    throw new GameError(409, 'ROUND_ACTIVE', 'Ronde masih berjalan. Selesaikan dulu.');
  }

  grantComp() {
    if (this.phase !== 'betting' && this.phase !== 'settled') {
      throw new GameError(409, 'NOT_BETTING', 'Chip komplimen hanya bisa diklaim saat fase taruhan.');
    }
    const you = this._seat('you');
    if (you.bankroll >= this.rules.minBet) {
      throw new GameError(409, 'NOT_ELIGIBLE', 'Saldomu masih cukup untuk bermain.');
    }
    you.bankroll = roundMoney(you.bankroll + this.rules.compAmount);
    this._log(`Kamu mengklaim chip komplimen $${formatMoney(this.rules.compAmount)}.`, 'gold', 'you');
    this._emit();
    return this.publicState();
  }

  startRound(rawBet, at = Date.now()) {
    const you = this._seat('you');
    const qoder = this._seat('qoder');

    let bet;
    if (this.phase === 'settled') {
      bet = validateUserBet(rawBet, you.bankroll, this.rules);
      this._clearForBetting();
    } else if (this.phase === 'betting') {
      bet = validateUserBet(rawBet, you.bankroll, this.rules);
    } else {
      throw new GameError(409, 'ROUND_ACTIVE', 'Ronde masih berjalan.');
    }

    this.nextActionAt = null;

    if (qoder.bankroll + 1e-9 < this.rules.minBet) {
      qoder.bankroll = roundMoney(qoder.bankroll + this.rules.compAmount);
      this._log(`House menambah modal komplimen $${formatMoney(this.rules.compAmount)} untuk Qoder.`, 'info', 'qoder');
    }

    const shuffled = this.shoe.length < this.rules.cutCard;
    if (shuffled) this._newShoe(false);

    const qBet = this._askAiBet(qoder);

    this.round += 1;
    if (shuffled) {
      this._log('Shoe diacak ulang — 6 deck baru, penghitung kembali ke nol.', 'info', 'dealer');
    }
    this._log(`Ronde ${this.round} dimulai.`, 'neutral', 'dealer');
    this._log(
      `Taruhan terpasang — Kamu $${formatMoney(bet)} · Qoder $${formatMoney(qBet)}.`,
      'neutral',
      null,
    );

    you.lastBet = bet;
    you.bet = bet;
    you.wager = bet;
    you.bankroll = roundMoney(you.bankroll - bet);

    qoder.lastBet = qBet;
    qoder.bet = qBet;
    qoder.wager = qBet;
    qoder.bankroll = roundMoney(qoder.bankroll - qBet);

    for (const [seatId, player] of [['ai3', this.prisma], ['ai4', this.claude]]) {
      if (!player) continue;
      const seat = this._seat(seatId);
      if (seat.bankroll < this.rules.minBet) {
        seat.bankroll = roundMoney(seat.bankroll + this.rules.compAmount);
      }
      const aiBet = normalizeAiBet(player.decideBet({ minBet: this.rules.minBet }), seat.bankroll, this.rules);
      seat.lastBet = aiBet;
      seat.bet = aiBet;
      seat.wager = aiBet;
      seat.bankroll = roundMoney(seat.bankroll - aiBet);
      this._log(`${seat.name}: Taruhan $${formatMoney(aiBet)}.`, 'ai', seat.id);
    }

    const activeSeats = this.seats.filter((seat) => seat.active);

    for (const seat of activeSeats) {
      const card = this._drawVisibleCard();
      seat.hands = [this._makeHand({ cards: [card], bet: seat.bet })];
    }
    const upcard = this._drawVisibleCard();
    for (const seat of activeSeats) {
      const second = this._drawVisibleCard();
      seat.hands[0].cards.push(second);
    }
    const hole = this._drawCard();
    this.dealer = { cards: [upcard, hole], holeRevealed: false };

    for (const seat of activeSeats) {
      const hand = seat.hands[0];
      hand.isNatural = handValue(hand.cards).total === 21;
      if (hand.isNatural) {
        this._log(`${this._seatLabel(seat)} mendapat BLACKJACK!`, 'gold', seat.id);
      }
    }

    const upIsAceOrTen = upcard.value === 11 || upcard.value === 10;
    if (upIsAceOrTen) {
      if (handValue(this.dealer.cards).total === 21) {
        this.dealer.holeRevealed = true;
        this._countVisible(hole);
        this._log(`Dealer membuka kartu tertutup: ${cardLabel(hole)} — BLACKJACK!`, 'bad', 'dealer');
        this.activeSeatId = null;
        this.activeHandIndex = null;
        this._settle({ dealerNatural: true });
        return this.publicState();
      }
      this._log('Dealer memeriksa kartu tertutup — tidak ada blackjack.', 'neutral', 'dealer');
    }

    this._beginSeatTurn(activeSeats[0].id, at);
    return this.publicState();
  }

  playerAction(actionInput, at = Date.now()) {
    if (this.phase !== 'player_turn' || this.activeSeatId !== 'you') {
      throw new GameError(409, 'NOT_YOUR_TURN', 'Sekarang bukan giliranmu.');
    }
    const action = normalizeAiAction(actionInput);
    if (!action) {
      throw new GameError(400, 'INVALID_ACTION', 'Aksi tidak dikenal.');
    }
    const { seat, hand } = this._activeHand();
    if (!seat || !hand) {
      throw new GameError(409, 'NO_ACTIVE_HAND', 'Tidak ada tangan aktif.');
    }
    const legal = this._legalActions(seat, hand);
    if (!legal[action]) {
      throw new GameError(409, 'ACTION_NOT_ALLOWED', this._actionNotAllowedMessage(action, seat, hand));
    }
    this._applyAction(seat, action, at);
    return this.publicState();
  }

  // ---------------------------------------------------------------- AI turn

  _askAiBet(qoder) {
    const context = {
      mode: 'bet',
      bankroll: qoder.bankroll,
      minBet: this.rules.minBet,
      maxBet: this.rules.maxBet,
      betStep: this.rules.betStep,
      runningCount: this.runningCount,
      unseenCards: this.shoe.length,
      decksRemaining: Math.max(this.shoe.length / 52, 0.5),
      totalCards: this.rules.decks * 52,
      round: this.round + 1,
      lastBet: qoder.lastBet,
      lastNet: qoder.lastNet,
      rules: {
        decks: this.rules.decks,
        blackjackPayout: this.rules.blackjackPayout,
        dealerStandsSoft17: this.rules.dealerStandsSoft17,
      },
    };
    let raw = null;
    try {
      raw = this.ai.decideBet(context);
    } catch {
      raw = null;
    }
    return normalizeAiBet(raw, qoder.bankroll, this.rules);
  }

  _aiActionContext(seat, hand, legal) {
    const value = handValue(hand.cards);
    const up = this.dealer.cards[0];
    const hiddenHole = this.dealer.cards.length > 1 && !this.dealer.holeRevealed ? 1 : 0;
    const unseenCards = this.shoe.length + hiddenHole;
    return {
      mode: 'action',
      bankroll: seat.bankroll,
      bet: hand.bet,
      hand: {
        cards: hand.cards.map((card) => ({ rank: card.rank, value: card.value })),
        total: value.total,
        soft: value.soft,
        isPair: isPair(hand.cards),
        isBlackjack: hand.isNatural,
        cardCount: hand.cards.length,
        isSplit: hand.isSplit,
        splitAces: hand.splitAces,
        doubled: hand.doubled,
      },
      dealerUp: { rank: up.rank, value: up.value },
      canHit: legal.hit,
      canStand: legal.stand,
      canDouble: legal.double,
      canSplit: legal.split,
      handIndex: this.activeHandIndex,
      handsCount: seat.hands.length,
      maxHands: this.rules.maxHands,
      runningCount: this.runningCount,
      unseenCards,
      decksRemaining: Math.max(unseenCards / 52, 0.5),
      round: this.round,
      rules: {
        decks: this.rules.decks,
        blackjackPayout: this.rules.blackjackPayout,
        dealerStandsSoft17: this.rules.dealerStandsSoft17,
        doubleAfterSplit: this.rules.doubleAfterSplit,
        maxHands: this.rules.maxHands,
      },
    };
  }

  /** Kartu terbuka di kursi lain dan tangan lain: tanpa Qoder, upcard, dan hole card. */
  _cardsSeenBy(activeHand) {
    return this.seats
      .filter((seat) => seat.id !== 'qoder')
      .flatMap((seat) => seat.hands)
      .filter((hand) => hand !== activeHand)
      .flatMap((hand) => hand.cards.map((card) => ({ rank: card.rank, value: card.value })));
  }

  _fallbackAiAction(seat, hand, legal) {
    const value = handValue(hand.cards);
    if (legal.hit && (value.total < 17 || (value.soft && value.total < 18))) return 'hit';
    return legal.stand ? 'stand' : 'hit';
  }

  _runAiMove(at = Date.now()) {
    if (this.phase !== 'qoder_turn') return;
    const seat = this._seat(this.activeSeatId);
    const player = { ai3: this.prisma, ai4: this.claude }[seat?.id] ?? this.ai;
    const hand = seat?.hands?.[this.activeHandIndex];
    if (!seat || !hand) {
      this._finishSeat(seat || this._seat('you'), at);
      return;
    }
    const legal = this._legalActions(seat, hand);
    const context = this._aiActionContext(seat, hand, legal);
    if (seat.id === 'ai4') {
      // runningCount ikut menghitung kartu tertutup Qoder, jadi tidak diberikan ke Claude.
      delete context.runningCount;
      context.seenCards = this._cardsSeenBy(hand);
    }
    let chosen = null;
    try {
      chosen = normalizeAiAction(player.decideAction(context));
    } catch {
      chosen = null;
    }
    if (!chosen || !legal[chosen]) {
      chosen = this._fallbackAiAction(seat, hand, legal);
    }
    try {
      this._applyAction(seat, chosen, at);
    } catch {
      hand.status = 'stand';
      this._log(`${seat.name}: Stand (aksi cadangan).`, 'ai', seat.id);
      this._advanceSeat(seat, at);
    }
  }

  // ---------------------------------------------------------------- turn flow

  _beginSeatTurn(seatId, at = Date.now()) {
    const seat = this._seat(seatId);
    if (!seat || !seat.active) {
      this._startDealerTurn(at);
      return;
    }
    this.activeSeatId = seatId;
    this.activeHandIndex = 0;
    seat.lastAction = null;
    this._advanceSeat(seat, at);
  }

  _advanceSeat(seat, at = Date.now()) {
    let index = this.activeHandIndex ?? 0;
    while (index < seat.hands.length) {
      const hand = seat.hands[index];
      if (hand.status !== 'active') {
        index += 1;
        continue;
      }
      const value = handValue(hand.cards);
      if (hand.isNatural || hand.splitAces || value.total >= 21) {
        hand.status = 'stand';
        index += 1;
        continue;
      }
      break;
    }

    if (index >= seat.hands.length) {
      this.activeHandIndex = null;
      this._finishSeat(seat, at);
      return;
    }

    this.activeHandIndex = index;
    if (seat.type === 'human') {
      this.phase = 'player_turn';
      this.nextActionAt = null;
      this._emit();
    } else {
      this.phase = 'qoder_turn';
      this.nextActionAt = at + this.aiDelay;
      this._emit();
    }
  }

  _finishSeat(seat, at = Date.now()) {
    this.activeSeatId = null;
    this.activeHandIndex = null;
    if (!seat) {
      this._startDealerTurn(at);
      return;
    }
    const startIndex = SEAT_ORDER.indexOf(seat.id);
    for (let i = startIndex + 1; i < SEAT_ORDER.length; i += 1) {
      const nextSeat = this._seat(SEAT_ORDER[i]);
      if (nextSeat && nextSeat.active) {
        this._beginSeatTurn(nextSeat.id, at);
        return;
      }
    }
    this._startDealerTurn(at);
  }

  _actionNotAllowedMessage(action, seat, hand) {
    if (action === 'double') {
      if (hand.cards.length !== 2) return 'Double hanya bisa dilakukan pada dua kartu pertama.';
      if (seat.bankroll + 1e-9 < hand.bet) return 'Saldo tidak cukup untuk Double.';
      return 'Double tidak tersedia untuk tangan ini.';
    }
    if (action === 'split') {
      if (!isPair(hand.cards)) return 'Split hanya untuk dua kartu dengan nilai sama.';
      if (seat.hands.length >= this.rules.maxHands) return `Maksimal ${this.rules.maxHands} tangan.`;
      if (hand.splitAces) return 'Ace hasil split hanya mendapat satu kartu.';
      if (seat.bankroll + 1e-9 < hand.bet) return 'Saldo tidak cukup untuk Split.';
      return 'Split tidak tersedia untuk tangan ini.';
    }
    return 'Aksi tidak tersedia.';
  }

  _applyAction(seat, action, at = Date.now()) {
    const index = this.activeHandIndex;
    const hand = seat.hands[index];
    const legal = this._legalActions(seat, hand);
    if (!hand || !legal[action]) {
      throw new GameError(409, 'ACTION_NOT_ALLOWED', 'Aksi tidak tersedia.');
    }
    const who = this._seatLabel(seat);
    const isAi = seat.type === 'ai';
    const actor = seat.hands.length > 1 ? `${who} T${index + 1}` : who;

    const hideCards = seat.id === 'qoder';

    if (action === 'hit') {
      const card = this._drawVisibleCard();
      hand.cards.push(card);
      const value = handValue(hand.cards);
      seat.lastAction = 'Hit';
      if (value.total > 21) {
        hand.status = 'bust';
        const text = hideCards
          ? `${actor}: Hit — BUST (${value.total}).`
          : `${actor}: Hit → ${cardLabel(card)} — BUST (${value.total}).`;
        this._log(text, 'bad', seat.id);
      } else if (value.total === 21) {
        hand.status = 'stand';
        const text = hideCards ? `${actor}: Hit — 21!` : `${actor}: Hit → ${cardLabel(card)} — 21!`;
        this._log(text, isAi ? 'ai' : 'good', seat.id);
      } else {
        const text = hideCards
          ? `${actor}: Hit → total ${value.total}${value.soft ? ' lembut' : ''}.`
          : `${actor}: Hit → ${cardLabel(card)} (total ${value.total}${value.soft ? ' lembut' : ''}).`;
        this._log(text, isAi ? 'ai' : 'neutral', seat.id);
      }
    } else if (action === 'stand') {
      hand.status = 'stand';
      seat.lastAction = 'Stand';
      const value = handValue(hand.cards);
      this._log(`${actor}: Stand di ${value.total}.`, isAi ? 'ai' : 'neutral', seat.id);
    } else if (action === 'double') {
      const extra = hand.bet;
      seat.bankroll = roundMoney(seat.bankroll - extra);
      seat.wager = roundMoney(seat.wager + extra);
      hand.bet = roundMoney(hand.bet + extra);
      hand.doubled = true;
      seat.lastAction = 'Double';
      const card = this._drawVisibleCard();
      hand.cards.push(card);
      const value = handValue(hand.cards);
      if (value.total > 21) {
        hand.status = 'bust';
        const text = hideCards
          ? `${actor}: Double — BUST (${value.total}) · taruhan $${formatMoney(hand.bet)}.`
          : `${actor}: Double → ${cardLabel(card)} — BUST (${value.total}) · taruhan $${formatMoney(hand.bet)}.`;
        this._log(text, 'bad', seat.id);
      } else {
        hand.status = 'stand';
        const text = hideCards
          ? `${actor}: Double → total ${value.total} · taruhan $${formatMoney(hand.bet)}.`
          : `${actor}: Double → ${cardLabel(card)} (total ${value.total}) · taruhan $${formatMoney(hand.bet)}.`;
        this._log(text, isAi ? 'ai' : 'gold', seat.id);
      }
    } else if (action === 'split') {
      const originalBet = hand.bet;
      const first = hand.cards[0];
      const second = hand.cards[1];
      const aces = first.value === 11;
      hand.cards = [first];
      hand.isSplit = true;
      hand.isNatural = false;
      hand.splitAces = aces;
      hand.doubled = false;
      hand.status = 'active';

      const newHand = this._makeHand({
        cards: [second],
        bet: originalBet,
        isSplit: true,
        splitAces: aces,
      });
      seat.hands.splice(index + 1, 0, newHand);
      seat.bankroll = roundMoney(seat.bankroll - originalBet);
      seat.wager = roundMoney(seat.wager + originalBet);
      seat.lastAction = 'Split';

      const cardOne = this._drawVisibleCard();
      hand.cards.push(cardOne);
      const cardTwo = this._drawVisibleCard();
      newHand.cards.push(cardTwo);

      const text = hideCards
        ? `${actor}: Split → ${seat.hands.length} tangan.`
        : `${actor}: Split ${first.rank}+${second.rank} → ${cardLabel(cardOne)} | ${cardLabel(cardTwo)} · ${seat.hands.length} tangan.`;
      this._log(text, isAi ? 'ai' : 'gold', seat.id);
    }

    this._advanceSeat(seat, at);
  }

  // ---------------------------------------------------------------- dealer

  _needsDealerPlay() {
    for (const seat of this.seats) {
      if (!seat.active) continue;
      for (const hand of seat.hands) {
        if (hand.status !== 'bust' && !hand.isNatural) return true;
      }
    }
    return false;
  }

  _startDealerTurn(at = Date.now()) {
    this.activeSeatId = null;
    this.activeHandIndex = null;
    this.phase = 'dealer_turn';
    if (!this.dealer.holeRevealed) {
      this.dealer.holeRevealed = true;
      const hole = this.dealer.cards[1];
      this._countVisible(hole);
      const value = handValue(this.dealer.cards);
      this._log(
        `Dealer membuka kartu tertutup: ${cardLabel(hole)} (total ${value.total}${value.soft ? ' lembut' : ''}).`,
        'neutral',
        'dealer',
      );
    }
    this.nextActionAt = at + this.dealerDelay;
    this._emit();
  }

  _dealerStep(at = Date.now()) {
    if (this.phase !== 'dealer_turn') return;
    const value = handValue(this.dealer.cards);
    if (this._needsDealerPlay() && value.total < 17) {
      const card = this._drawVisibleCard();
      this.dealer.cards.push(card);
      const next = handValue(this.dealer.cards);
      if (next.total > 21) {
        this._log(`Dealer menarik ${cardLabel(card)} → BUST (${next.total}).`, 'good', 'dealer');
      } else {
        this._log(
          `Dealer menarik ${cardLabel(card)} → total ${next.total}${next.soft ? ' lembut' : ''}.`,
          'neutral',
          'dealer',
        );
      }
      this.nextActionAt = at + this.dealerDelay;
      this._emit();
      return;
    }
    this._settle({ dealerNatural: false });
  }

  // ---------------------------------------------------------------- settlement

  _handOutcomeText(hand, dealerTotal, dealerNatural) {
    const value = handValue(hand.cards);
    const dealerText = dealerNatural ? 'Blackjack' : dealerTotal > 21 ? `Bust ${dealerTotal}` : `${dealerTotal}`;
    if (hand.result === 'blackjack') return `Blackjack 21 vs Dealer ${dealerText}`;
    const label = hand.result === 'win' ? 'Menang' : hand.result === 'push' ? 'Seri' : 'Kalah';
    const total = value.total > 21 ? `Bust ${value.total}` : `${value.total}`;
    return `${label} ${total} vs Dealer ${dealerText}`;
  }

  _settle({ dealerNatural }) {
    this.nextActionAt = null;
    const dealerTotal = handValue(this.dealer.cards).total;
    const resultLines = [];

    for (const seat of this.seats) {
      if (!seat.active) continue;
      let payout = 0;
      let wager = 0;

      for (const hand of seat.hands) {
        const value = handValue(hand.cards);
        wager += hand.bet;
        let result;
        let handPayout = 0;

        if (dealerNatural) {
          if (hand.isNatural) {
            result = 'push';
            handPayout = hand.bet;
          } else {
            result = 'lose';
          }
        } else if (hand.isNatural) {
          result = 'blackjack';
          handPayout = roundMoney(hand.bet * (1 + this.rules.blackjackPayout));
        } else if (hand.status === 'bust' || value.total > 21) {
          result = 'lose';
        } else if (dealerTotal > 21 || value.total > dealerTotal) {
          result = 'win';
          handPayout = roundMoney(hand.bet * 2);
        } else if (value.total === dealerTotal) {
          result = 'push';
          handPayout = hand.bet;
        } else {
          result = 'lose';
        }

        hand.result = result;
        hand.payout = roundMoney(handPayout);
        hand.net = roundMoney(hand.payout - hand.bet);
        if (hand.status === 'active') hand.status = 'stand';
        payout += handPayout;
      }

      seat.wager = roundMoney(wager);
      seat.payout = roundMoney(payout);
      seat.net = roundMoney(seat.payout - wager);
      seat.result = seat.net > 0 ? 'win' : seat.net < 0 ? 'lose' : 'push';
      seat.lastNet = seat.net;
      seat.bankroll = roundMoney(seat.bankroll + seat.payout);

      const sign = seat.net > 0 ? '+' : seat.net < 0 ? '−' : '±';
      const netText = `${sign}$${formatMoney(seat.net)}`;
      let outcomeText;
      if (seat.hands.length === 1) {
        outcomeText = this._handOutcomeText(seat.hands[0], dealerTotal, dealerNatural);
      } else {
        const dealerText = dealerNatural ? 'Blackjack' : dealerTotal > 21 ? `Bust ${dealerTotal}` : `${dealerTotal}`;
        const parts = seat.hands.map((hand, i) => {
          const value = handValue(hand.cards);
          const label = hand.result === 'win' ? 'Menang' : hand.result === 'push' ? 'Seri' : 'Kalah';
          const total = value.total > 21 ? `Bust ${value.total}` : `${value.total}`;
          return `T${i + 1} ${label} ${total}`;
        });
        outcomeText = `${parts.join(' · ')} (Dealer ${dealerText})`;
      }
      const label = this._seatLabel(seat);
      const tone = seat.net > 0 ? 'good' : seat.net < 0 ? 'bad' : 'neutral';
      resultLines.push({
        text: `${label}: ${netText} — ${outcomeText}.`,
        tone,
        seat: seat.id,
      });
    }

    for (const line of resultLines.reverse()) {
      this._log(line.text, line.tone, line.seat);
    }

    const you = this._seat('you');
    const qoder = this._seat('qoder');
    this.history.unshift({
      round: this.round,
      ts: Date.now(),
      dealer: {
        total: dealerTotal,
        bust: dealerTotal > 21,
        blackjack: dealerNatural,
      },
      you: { net: you.net, bankroll: you.bankroll, result: you.result },
      qoder: { net: qoder.net, bankroll: qoder.bankroll, result: qoder.result },
    });
    if (this.history.length > 30) this.history.length = 30;

    this.phase = 'settled';
    this.activeSeatId = null;
    this.activeHandIndex = null;
    this.nextActionAt = null;
    this._emit();
  }

  /**
   * Memajukan giliran AI/dealer yang sudah jatuh tempo tanpa timer proses.
   * Dipanggil oleh API pada setiap request/poll; mendukung serverless.
   */
  advance(now = Date.now()) {
    let changed = false;
    for (let steps = 0; steps < 128; steps += 1) {
      if (this.phase !== 'qoder_turn' && this.phase !== 'dealer_turn') break;
      if (this.nextActionAt == null) this.nextActionAt = now;
      if (now < this.nextActionAt) break;
      this.nextActionAt = null;
      changed = true;
      if (this.phase === 'qoder_turn') this._runAiMove(now);
      else this._dealerStep(now);
    }
    return changed;
  }

  // ---------------------------------------------------------------- sync

  _emit() {
    this.revision += 1;
    this.onChange(this.publicState());
  }
}
