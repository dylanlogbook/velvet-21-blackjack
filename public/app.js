(() => {
  'use strict';

  const SUIT_SYMBOLS = { spades: '♠', hearts: '♥', diamonds: '♦', clubs: '♣' };
  const SUIT_NAMES = { spades: 'sekop', hearts: 'hati', diamonds: 'wajik', clubs: 'keriting' };
  const RANK_NAMES = { A: 'Ace', J: 'Jack', Q: 'Queen', K: 'King' };
  const VALID_TONES = new Set(['neutral', 'info', 'good', 'bad', 'gold', 'ai']);
  const RESULT_LABELS = { win: 'Menang', lose: 'Kalah', push: 'Seri', blackjack: 'Blackjack' };
  const CHIP_VALUES = [5, 25, 100, 500];

  const Q_ICON = `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M16 2.8 27.2 9v14L16 29.2 4.8 23V9Z" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="15" cy="15.4" r="5.5" stroke="currentColor" stroke-width="1.8"/>
    <path d="M18.6 19.1 23 23.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`;

  const LOCK_ICON = `<svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <rect x="2.2" y="5.2" width="7.6" height="5.3" rx="1.2" stroke="currentColor" stroke-width="1.2"/>
    <path d="M4 5.2V3.9a2 2 0 0 1 4 0v1.3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
  </svg>`;

  const ACTION_ICONS = {
    hit: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 4.2v11.6M4.2 10h11.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    stand: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M6.6 3.2h6.8L16.8 6.6v6.8l-3.4 3.4H6.6l-3.4-3.4V6.6Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M7.3 10h5.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    double: '<span class="icon-x2" aria-hidden="true">×2</span>',
    split: '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.7" y="4" width="6" height="12" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="11.3" y="4" width="6" height="12" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg>',
  };

  const state = {
    game: null,
    lastRev: -1,
    initialized: false,
    selectedBet: 0,
    busy: false,
    connected: false,
    seenCards: new Set(),
    maxLogNum: 0,
    newCardsThisUpdate: 0,
    rulesOpen: false,
    soundOn: loadSoundPref(),
    audioCtx: null,
    noiseBuffer: null,
    polling: false,
    lastPollAt: 0,
  };

  let newCardCursor = 0;
  let toastTimer = null;
  const dom = {};

  // ------------------------------------------------------------------ utils

  function loadSoundPref() {
    try {
      return window.localStorage.getItem('velvet21.sound') !== 'off';
    } catch {
      return true;
    }
  }

  function saveSoundPref() {
    try {
      window.localStorage.setItem('velvet21.sound', state.soundOn ? 'on' : 'off');
    } catch {
      /* abaikan */
    }
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function formatMoney(value) {
    const num = Math.abs(Number(value) || 0);
    const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
    const hasFraction = Math.abs(rounded - Math.round(rounded)) > 1e-9;
    return `$${rounded.toLocaleString('en-US', {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: 2,
    })}`;
  }

  function formatSigned(value) {
    const rounded = Math.round((Number(value) || 0) * 100) / 100;
    if (Math.abs(rounded) < 0.005) return '±$0';
    return `${rounded > 0 ? '+' : '−'}${formatMoney(rounded)}`;
  }

  function netTone(value) {
    const n = Number(value) || 0;
    return n > 0 ? 'win' : n < 0 ? 'lose' : 'push';
  }

  function getSeat(game, id) {
    return game && Array.isArray(game.seats) ? game.seats.find((seat) => seat.id === id) || null : null;
  }

  function maxAffordableBet(game, bankroll) {
    const rules = game.rules;
    const safeBankroll = Math.max(0, Number(bankroll) || 0);
    const max = Math.min(rules.maxBet, Math.floor((safeBankroll + 1e-9) / rules.betStep) * rules.betStep);
    return Math.max(0, max);
  }

  function isAffordable(game, bankroll, bet) {
    const rules = game.rules;
    if (!Number.isFinite(bet)) return false;
    if (bet < rules.minBet || bet > rules.maxBet) return false;
    if (bet % rules.betStep !== 0) return false;
    return bet <= maxAffordableBet(game, bankroll);
  }

  function handPair(cards) {
    return Array.isArray(cards) && cards.length === 2 && cards[0].value === cards[1].value;
  }

  // ------------------------------------------------------------------ sounds

  function ensureAudio() {
    if (!state.soundOn) return null;
    if (!state.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      try {
        state.audioCtx = new Ctx();
      } catch {
        return null;
      }
    }
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function unlockAudio() {
    const ctx = ensureAudio();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  function tone(freq, duration, options = {}) {
    if (!state.soundOn) return;
    const ctx = state.audioCtx || ensureAudio();
    if (!ctx) return;
    const { type = 'sine', gain = 0.03, delay = 0 } = options;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(gain, start + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.03);
  }

  function swish(duration = 0.09, gain = 0.03, delay = 0, freq = 1700) {
    if (!state.soundOn) return;
    const ctx = state.audioCtx || ensureAudio();
    if (!ctx) return;
    if (!state.noiseBuffer) {
      const len = Math.floor(ctx.sampleRate * 0.3);
      const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
      state.noiseBuffer = buffer;
    }
    const start = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = state.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, start);
    filter.Q.setValueAtTime(0.8, start);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(gain, start + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    src.connect(filter);
    filter.connect(amp);
    amp.connect(ctx.destination);
    src.start(start);
    src.stop(start + duration + 0.04);
  }

  function playSfx(name) {
    if (!state.soundOn || !state.audioCtx) return;
    if (name === 'chip') {
      tone(980, 0.045, { type: 'triangle', gain: 0.028 });
      tone(1460, 0.05, { type: 'triangle', gain: 0.016, delay: 0.026 });
    } else if (name === 'click') {
      tone(430, 0.04, { type: 'sine', gain: 0.02 });
    } else if (name === 'deal') {
      swish(0.085, 0.032, 0, 1700);
      tone(170, 0.04, { type: 'sine', gain: 0.024 });
    } else if (name === 'win') {
      tone(523.25, 0.28, { type: 'triangle', gain: 0.03 });
      tone(659.25, 0.3, { type: 'triangle', gain: 0.028, delay: 0.09 });
      tone(783.99, 0.36, { type: 'triangle', gain: 0.026, delay: 0.18 });
    } else if (name === 'blackjack') {
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, index) => {
        tone(freq, 0.34, { type: 'triangle', gain: 0.028, delay: index * 0.085 });
      });
    } else if (name === 'lose') {
      tone(220, 0.22, { type: 'sine', gain: 0.03 });
      tone(164.81, 0.32, { type: 'sine', gain: 0.026, delay: 0.12 });
    } else if (name === 'push') {
      tone(440, 0.12, { type: 'sine', gain: 0.022 });
      tone(440, 0.14, { type: 'sine', gain: 0.016, delay: 0.14 });
    }
  }

  function updateSoundButton() {
    if (!dom.btnSound) return;
    dom.btnSound.classList.toggle('is-off', !state.soundOn);
    dom.btnSound.setAttribute('aria-pressed', String(state.soundOn));
    dom.btnSound.title = state.soundOn ? 'Matikan suara' : 'Nyalakan suara';
    dom.btnSound.setAttribute('aria-label', state.soundOn ? 'Matikan suara' : 'Nyalakan suara');
    const label = document.getElementById('soundLabel');
    if (label) label.textContent = state.soundOn ? 'Suara' : 'Bisu';
  }

  // ------------------------------------------------------------------ card rendering

  function markNewCard(key) {
    if (state.seenCards.has(key)) return { isNew: false, delay: 0 };
    state.seenCards.add(key);
    const delay = Math.min(newCardCursor, 8) * 70;
    newCardCursor += 1;
    state.newCardsThisUpdate += 1;
    return { isNew: true, delay };
  }

  function cardMarkup(card, mark = { isNew: false, delay: 0 }) {
    const red = card.suit === 'hearts' || card.suit === 'diamonds';
    const symbol = SUIT_SYMBOLS[card.suit] || '';
    const isFace = card.rank === 'J' || card.rank === 'Q' || card.rank === 'K';
    const isAce = card.rank === 'A';
    const center = isFace
      ? `<span class="court-frame"><span class="court-letter">${esc(card.rank)}</span></span>`
      : `<span class="card-pip">${symbol}</span>`;
    const classes = [
      'card',
      red ? 'card--red' : 'card--black',
      isAce ? 'card--ace' : '',
      isFace ? 'card--face' : '',
      mark.isNew ? 'is-new' : '',
    ].filter(Boolean).join(' ');
    const aria = `${RANK_NAMES[card.rank] || card.rank} ${SUIT_NAMES[card.suit] || ''}`.trim();
    return `<div class="${classes}" style="--deal-delay:${mark.delay}ms" role="img" aria-label="${esc(aria)}">
      <span class="card-corner card-corner--tl"><span class="card-rank">${esc(card.rank)}</span><span class="card-suit">${symbol}</span></span>
      <span class="card-center">${center}</span>
      <span class="card-corner card-corner--br"><span class="card-rank">${esc(card.rank)}</span><span class="card-suit">${symbol}</span></span>
    </div>`;
  }

  function cardBackMarkup(mark = { isNew: false, delay: 0 }, label = 'Kartu tertutup dealer') {
    return `<div class="card card--back${mark.isNew ? ' is-new' : ''}" style="--deal-delay:${mark.delay}ms" role="img" aria-label="${esc(label)}">
      <span class="card-back-pattern"><span class="card-back-mark"><span>Q</span></span></span>
    </div>`;
  }

  // ------------------------------------------------------------------ dealer

  function renderDealer() {
    const game = state.game;
    if (!game) return;
    const dealer = game.dealer;
    const total = dealer.total;
    const cardsHtml = dealer.cards.length
      ? dealer.cards.map((card) => {
        if (card.hidden) return cardBackMarkup(markNewCard(`back-r${game.round}`));
        return cardMarkup(card, markNewCard(card.id));
      }).join('')
      : '<div class="dealer-ghosts" aria-hidden="true"><span class="card-ghost"></span><span class="card-ghost"></span></div>';
    dom.dealerCards.innerHTML = cardsHtml;

    const isDealerBJ = dealer.cards.length === 2
      && !dealer.cards.some((card) => card.hidden)
      && total && total.value === 21;

    let badgeClass = 'total-badge total-badge--dealer';
    let badgeHtml = '—';
    if (total) {
      if (total.partial) {
        const up = dealer.cards[0];
        const upLabel = up.rank === 'A' ? 'A' : String(up.value);
        badgeHtml = `${esc(upLabel)}<span class="plus-q">+ ?</span>`;
      } else if (total.value > 21) {
        badgeHtml = `${total.value}<small>bust</small>`;
        badgeClass += ' is-bust';
      } else if (isDealerBJ) {
        badgeHtml = '21<small>blackjack</small>';
        badgeClass += ' is-bj';
      } else {
        badgeHtml = `${total.value}${total.soft && total.value < 21 ? '<small>lembut</small>' : ''}`;
      }
    } else {
      badgeClass += ' is-empty';
    }
    dom.dealerTotal.className = badgeClass;
    dom.dealerTotal.innerHTML = badgeHtml;

    let status = '';
    if (!dealer.cards.length) {
      status = game.phase === 'betting' ? 'Kartu tertutup dibagikan setelah taruhan' : '—';
    } else if (total && total.partial) {
      status = 'Satu kartu tertutup';
    } else if (game.phase === 'dealer_turn') {
      status = 'Dealer bermain…';
    } else if (game.phase === 'settled') {
      if (isDealerBJ) status = 'Dealer blackjack';
      else if (total.value > 21) status = 'Dealer bust';
      else status = `Dealer berhenti di ${total.value}${total.soft ? ' lembut' : ''}`;
    } else if (isDealerBJ) {
      status = 'Dealer blackjack';
    } else {
      status = `Total ${total.value}${total.soft ? ' lembut' : ''}`;
    }
    dom.dealerStatus.textContent = status;
  }

  // ------------------------------------------------------------------ center message

  function setCenter(eyebrow, titleHtml, detail, phase) {
    dom.centerEyebrow.textContent = eyebrow;
    dom.centerTitle.innerHTML = titleHtml;
    dom.centerDetail.textContent = detail;
    dom.centerStage.dataset.phase = phase;
  }

  function renderCenter() {
    const game = state.game;
    if (!game) return;
    const you = getSeat(game, 'you');
    const qoder = getSeat(game, 'qoder');
    const rules = game.rules;

    dom.resultStrip.hidden = true;
    dom.resultStrip.innerHTML = '';

    if (game.phase === 'betting') {
      const eyebrow = game.round > 0 ? `RONDE ${game.round + 1} SIAP` : 'MEJA DIBUKA · 4 KURSI';
      const detail = you.bankroll < rules.minBet
        ? 'Saldo di bawah taruhan minimum — klaim chip komplimen di bawah untuk lanjut bermain.'
        : `Pilih chip di bawah lalu bagikan kartu. Minimum $${rules.minBet}, maksimum $${rules.maxBet}.`;
      setCenter(eyebrow, 'Pasang <em>taruhanmu</em>', detail, 'betting');
      return;
    }

    if (game.phase === 'player_turn') {
      const hand = you.hands[game.activeHandIndex];
      let title = 'Giliranmu';
      let eyebrow = 'GILIRANMU · SEAT 01';
      let detail = 'Pilih Hit, Stand, Double, atau Split di bawah. Dealer membuka kartu tertutup setelah semua kursi selesai.';
      if (hand) {
        const totalText = `${hand.total.value}${hand.total.soft ? ' lembut' : ''}`;
        if (you.hands.length > 1) {
          eyebrow = `GILIRANMU · TANGAN ${game.activeHandIndex + 1} DARI ${you.hands.length}`;
          title = `Tangan ${game.activeHandIndex + 1} · total <em>${totalText}</em>`;
          detail = 'Pilih aksi untuk tangan aktif di bawah. Tangan lainnya menunggu giliran.';
        } else {
          title = `Total <em>${totalText}</em>, giliranmu`;
        }
      }
      setCenter(eyebrow, title, detail, 'player_turn');
      return;
    }

    if (game.phase === 'qoder_turn') {
      if (game.activeSeatId === 'ai4') {
        setCenter('SEAT 04 · CLAUDE STEADY', 'Claude sedang <em>berpikir</em>',
          'Claude menimbang nilai harapan dan besarnya ayunan hasil.', 'qoder_turn');
        return;
      }
      if (game.activeSeatId === 'ai3') {
        setCenter('SEAT 03 · PRISMA EV', 'Prisma sedang <em>berpikir</em>',
          'Prisma menghitung nilai harapan untuk memilih aksi.', 'qoder_turn');
        return;
      }
      setCenter(
        'SEAT 02 · QODER ENGINE',
        'Qoder sedang <em>berpikir</em>',
        'Mesin Q-EDGE membaca meja dan memilih aksi. Keputusan akan tampil di kursi Qoder.',
        'qoder_turn',
      );
      return;
    }

    if (game.phase === 'dealer_turn') {
      setCenter(
        'DEALER BERMAIN',
        'Dealer <em>menyelesaikan</em> tangan',
        'Kartu tertutup sudah dibuka. Dealer berhenti di angka 17 ke atas, termasuk soft 17.',
        'dealer_turn',
      );
      return;
    }

    if (game.phase === 'settled') {
      const dt = game.dealer.total ? game.dealer.total.value : 0;
      const isDBJ = game.dealer.cards.length === 2
        && !game.dealer.cards.some((card) => card.hidden)
        && dt === 21;
      const dealerText = isDBJ ? 'Dealer blackjack' : dt > 21 ? `Dealer bust di ${dt}` : `Dealer berhenti di ${dt}`;
      const hasBJ = you.hands.some((hand) => hand.result === 'blackjack');
      let title;
      if (you.net > 0) title = hasBJ ? 'Blackjack! <em>Kamu menang</em>' : 'Kamu <em>menang</em>';
      else if (you.net < 0) title = 'Dealer <em>mengambil ronde ini</em>';
      else title = 'Ronde <em>seri</em>';
      const players = game.seats.filter((seat) => seat.type !== 'empty');
      const balanceLine = players.map((seat) => `${seat.id === 'you' ? 'Kamu' : seat.name} ${formatMoney(seat.bankroll)}`).join(' · ');
      setCenter(
        `RONDE ${game.round} SELESAI`,
        title,
        `${dealerText}. Saldo ${balanceLine}.`,
        'settled',
      );
      const dealerDisplay = isDBJ ? 'Blackjack' : dt > 21 ? `Bust ${dt}` : `${dt}`;
      const pills = [`<span class="result-pill result-pill--dealer">Dealer <b>${esc(dealerDisplay)}</b></span>`];
      for (const seat of players) {
        const tone = netTone(seat.net);
        pills.push(`<span class="result-pill result-pill--${tone}">${esc(seat.id === 'you' ? 'Kamu' : seat.name)} <b>${formatSigned(seat.net)}</b></span>`);
      }
      dom.resultStrip.innerHTML = pills.join('');
      dom.resultStrip.hidden = false;
    }
  }

  // ------------------------------------------------------------------ seats

  function renderHand(hand, index, seat, game) {
    const cardsHtml = hand.cards.map((card, cardIndex) => {
      if (card.hidden) {
        return cardBackMarkup(
          markNewCard(`back-${hand.id}-${cardIndex}`),
          seat.id === 'qoder' ? 'Kartu Qoder tertutup' : 'Kartu tertutup',
        );
      }
      return cardMarkup(card, markNewCard(card.id));
    }).join('');
    const totalValue = hand.total.value;
    let totalClass = 'total-badge hand-total';
    let totalHtml;
    if (hand.status === 'bust' || totalValue > 21) {
      totalClass += ' is-bust';
      totalHtml = `${totalValue}<small>bust</small>`;
    } else if (hand.isNatural) {
      totalClass += ' is-bj';
      totalHtml = 'BJ<small>21</small>';
    } else {
      totalHtml = `${totalValue}${hand.total.soft && totalValue < 21 ? '<small>lembut</small>' : ''}`;
    }

    const multi = seat.hands.length > 1;
    const tag = multi ? `<span class="hand-tag">T${index + 1}</span>` : '';
    const dim = game.activeSeatId === seat.id && !hand.isActive && multi && game.phase !== 'settled';
    const classes = [
      'hand',
      hand.isActive ? 'is-active' : '',
      dim ? 'is-dim' : '',
      hand.result ? 'is-settled' : '',
    ].filter(Boolean).join(' ');

    let resultHtml = '';
    if (hand.result) {
      const label = RESULT_LABELS[hand.result] || hand.result;
      const text = hand.result === 'push' ? 'Seri' : `${label} ${formatSigned(hand.net)}`;
      resultHtml = `<span class="hand-result hand-result--${esc(hand.result)}">${esc(text)}</span>`;
    }

    const bustLabel = hand.doubled ? ' ×2' : '';
    return `<div class="${classes}">
      <div class="hand-cards">${cardsHtml}</div>
      <div class="hand-meta">
        ${tag}
        <span class="${totalClass}">${totalHtml}</span>
        <span class="hand-bet"><span class="bet-dot" aria-hidden="true"></span>${formatMoney(hand.bet)}${bustLabel}</span>
      </div>
      ${resultHtml}
    </div>`;
  }

  function seatStatus(seat, game, isActive) {
    if (game.phase === 'settled' && seat.result) {
      const hasBJ = seat.hands.some((hand) => hand.result === 'blackjack');
      if (seat.net > 0) {
        return {
          text: hasBJ ? `Blackjack! ${formatSigned(seat.net)}` : `Untung ${formatSigned(seat.net)}`,
          cls: 'seat-status--win',
        };
      }
      if (seat.net < 0) return { text: `Kalah ${formatSigned(seat.net)}`, cls: 'seat-status--lose' };
      return { text: 'Seri · taruhan kembali', cls: 'seat-status--push' };
    }
    if (isActive && game.phase === 'qoder_turn') {
      return {
        html: 'Membaca meja<span class="mini-dots" aria-hidden="true"><i></i><i></i><i></i></span>',
        cls: 'seat-status--active',
      };
    }
    if (isActive && game.phase === 'player_turn') {
      return { text: 'Giliranmu — pilih aksi', cls: 'seat-status--active' };
    }
    if (game.phase === 'betting') {
      if (seat.id === 'you' && seat.bankroll + 1e-9 < game.rules.minBet) {
        return { text: 'Saldo di bawah minimum', cls: 'seat-status--push' };
      }
      return { text: seat.id === 'you' ? 'Siap memasang taruhan' : `${seat.engine} siaga`, cls: '' };
    }
    if (game.phase === 'qoder_turn') {
      const order = game.seats.map((item) => item.id);
      const done = order.indexOf(seat.id) < order.indexOf(game.activeSeatId);
      return { text: done ? 'Selesai' : 'Menunggu giliran', cls: '' };
    }
    if (game.phase === 'dealer_turn') {
      return { text: seat.id === 'you' ? 'Menunggu dealer' : 'Selesai', cls: '' };
    }
    if (game.phase === 'player_turn') {
      return { text: 'Menunggu giliran', cls: '' };
    }
    return { text: seat.lastAction ? `Terakhir: ${seat.lastAction}` : '—', cls: '' };
  }

  function renderSeat(seat, game) {
    if (seat.type === 'empty') {
      return `<div class="seat seat--empty" data-seat="${esc(seat.id)}" role="group" aria-label="Seat ${seat.seatNo} kosong">
        <div class="empty-orbit" aria-hidden="true"><span>+</span></div>
        <p class="empty-title">Seat 0${esc(seat.seatNo)} · Kosong</p>
        <p class="empty-sub">Menunggu AI lain</p>
      </div>`;
    }

    const isActive = game.activeSeatId === seat.id;
    const isThinking = isActive && game.phase === 'qoder_turn';
    const turnLabel = isActive
      ? (isThinking ? `${esc(seat.name.toUpperCase())} BERPIKIR` : game.phase === 'player_turn' ? 'GILIRANMU' : '')
      : '';
    const classes = [
      'seat',
      seat.id === 'you' ? 'seat--human' : 'seat--ai',
      `seat--${seat.id}`,
      isActive ? 'is-active' : '',
      isThinking ? 'is-thinking' : '',
      game.phase === 'settled' ? 'is-settled' : '',
    ].filter(Boolean).join(' ');

    const isHuman = seat.type === 'human';
    const avatar = isHuman
      ? '<span class="avatar avatar--you" aria-hidden="true">K</span>'
      : seat.id === 'ai4' ? '<span class="avatar avatar--claude" aria-hidden="true">C</span>'
      : seat.id === 'ai3' ? '<span class="avatar avatar--prisma" aria-hidden="true">P</span>'
      : `<span class="avatar avatar--qoder" aria-hidden="true">${Q_ICON}</span>`;
    const nameMarkup = `${esc(seat.name)}${seat.id !== 'qoder' ? '' : `<span class="lock-chip" title="Algoritma Qoder tersimpan terenkripsi di server">${LOCK_ICON}<span class="lock-text">Terkunci</span></span>`}`;
    const sub = isHuman ? 'Seat 01 · Player' : `Seat 0${seat.seatNo} · ${seat.engine}`;

    let handsHtml;
    if (seat.hands.length) {
      handsHtml = seat.hands.map((hand, index) => renderHand(hand, index, seat, game)).join('');
    } else {
      const needsComp = isHuman && game.phase === 'betting' && seat.bankroll + 1e-9 < game.rules.minBet;
      const ghostLabel = game.phase === 'betting'
        ? (needsComp ? 'Butuh chip komplimen' : isHuman ? 'Pilih taruhanmu' : 'Menunggu taruhan')
        : 'Belum ada kartu';
      handsHtml = `<div class="ghost-cards" aria-hidden="true"><span class="card-ghost"></span><span class="card-ghost"></span></div><span class="hand-ghost-label">${ghostLabel}</span>`;
    }
    const handsClass = seat.hands.length ? 'seat-hands' : 'seat-hands is-empty';

    const status = seatStatus(seat, game, isActive);
    const statusContent = status.html || esc(status.text);
    const wagerText = seat.wager > 0 ? `Taruhan ${formatMoney(seat.wager)}` : '';
    const label = isHuman ? 'Kamu' : seat.name;

    return `<div class="${classes}" data-seat="${esc(seat.id)}"${turnLabel ? ` data-turn-label="${turnLabel}"` : ''} role="group" aria-label="Seat ${seat.seatNo} ${esc(label)}">
      <div class="seat-head">
        ${avatar}
        <div class="seat-id">
          <div class="seat-name">${nameMarkup}</div>
          <div class="seat-sub">${esc(sub)}</div>
        </div>
        <div class="seat-bank">
          <span class="seat-bank-label">Saldo</span>
          <span class="seat-bank-value">${formatMoney(seat.bankroll)}</span>
        </div>
      </div>
      <div class="${handsClass}">${handsHtml}</div>
      <div class="seat-foot">
        <span class="seat-status ${status.cls}">${statusContent}</span>
        <span class="seat-wager">${wagerText}</span>
      </div>
    </div>`;
  }

  function renderSeats() {
    const game = state.game;
    if (!game) return;
    dom.seats.innerHTML = game.seats.map((seat) => renderSeat(seat, game)).join('');
  }

  // ------------------------------------------------------------------ dock

  function doubleUnavailableReason(you, hand, rules) {
    if (!hand) return 'Tak tersedia';
    if (hand.cards.length !== 2) return 'Hanya 2 kartu';
    if (you.bankroll + 1e-9 < hand.bet) return 'Saldo kurang';
    return 'Tak tersedia';
  }

  function splitUnavailableReason(you, hand, rules) {
    if (!hand) return 'Tak tersedia';
    if (hand.cards.length !== 2) return 'Hanya 2 kartu';
    if (!handPair(hand.cards)) return 'Bukan pasangan';
    if (hand.splitAces) return 'Ace: 1 kartu';
    if (you.hands.length >= rules.maxHands) return `Maks. ${rules.maxHands} tangan`;
    if (you.bankroll + 1e-9 < hand.bet) return 'Saldo kurang';
    return 'Tak tersedia';
  }

  function actionButton(action, label, sub, disabled, title) {
    const key = { hit: 'H', stand: 'S', double: 'D', split: 'P' }[action];
    return `<button class="action-btn action-btn--${action}" type="button" data-action="${action}"${disabled ? ' disabled' : ''}${title ? ` title="${esc(title)}"` : ''} aria-keyshortcuts="${key}">
      <span class="action-icon" aria-hidden="true">${ACTION_ICONS[action]}</span>
      <span class="action-copy"><b>${esc(label)}</b><small>${esc(sub)}</small></span>
      <kbd>${key}</kbd>
    </button>`;
  }

  function renderDock() {
    const game = state.game;
    if (!game) return;
    dom.dock.dataset.phase = game.phase;
    const rules = game.rules;
    const you = getSeat(game, 'you');
    const qoder = getSeat(game, 'qoder');
    const busy = state.busy;

    if (game.phase === 'betting') {
      const maxAff = maxAffordableBet(game, you.bankroll);
      const noFunds = you.bankroll + 1e-9 < rules.minBet;
      const info = `<div class="dock-info">
        <span class="dock-label">Saldo Kamu</span>
        <strong class="dock-bankroll">${formatMoney(you.bankroll)}</strong>
        <span class="dock-sub">Meja <b>$${rules.minBet}–$${rules.maxBet}</b> · BJ <b>3:2</b></span>
      </div>`;

      if (noFunds) {
        dom.dock.innerHTML = `${info}
          <div class="dock-main"><div class="no-funds">Saldo di bawah taruhan minimum. Klaim chip komplimen untuk lanjut bermain.</div></div>
          <div class="dock-cta">
            <button class="btn btn--gold btn--deal" type="button" data-action="comp"${busy ? ' disabled' : ''}>Klaim Chip +${formatMoney(rules.compAmount)}</button>
            <span class="dock-hint">Saldo saat ini ${formatMoney(you.bankroll)}</span>
          </div>`;
        return;
      }

      const chipButtons = CHIP_VALUES.map((value) => {
        const cannotAdd = busy || state.selectedBet + value > maxAff;
        const title = cannotAdd && !busy ? 'Tidak bisa menambah — batas taruhan atau saldo' : '';
        return `<button class="chip-btn" type="button" data-action="chip" data-chip="${value}"${cannotAdd ? ' disabled' : ''} aria-label="Tambah chip ${formatMoney(value)}"${title ? ` title="${esc(title)}"` : ''}>
          <span class="chip chip--${value}">$${value}</span>
        </button>`;
      }).join('');

      const lastBet = Number(you.lastBet) || 0;
      const canRepeat = lastBet >= rules.minBet && lastBet <= maxAff && lastBet % rules.betStep === 0 && lastBet !== state.selectedBet;
      const quick = [
        canRepeat && !busy ? `<button class="text-btn" type="button" data-action="repeat" title="Pakai taruhan ronde sebelumnya">Ulangi ${formatMoney(lastBet)}</button>` : '',
        state.selectedBet > 0 && !busy ? '<button class="text-btn text-btn--muted" type="button" data-action="clear" title="Hapus taruhan (Backspace)">Hapus</button>' : '',
      ].filter(Boolean).join('');
      const canDeal = !busy && state.selectedBet >= rules.minBet && state.selectedBet <= maxAff;

      dom.dock.innerHTML = `${info}
        <div class="dock-main">
          <div class="chips-row" role="group" aria-label="Pilih chip taruhan">${chipButtons}</div>
          <div class="bet-box">
            <span class="dock-label">Taruhan Kamu</span>
            <div class="bet-line">
              <span class="bet-amount${state.selectedBet > 0 ? '' : ' is-zero'}">${formatMoney(state.selectedBet)}</span>
              <div class="bet-quick">${quick}</div>
            </div>
          </div>
        </div>
        <div class="dock-cta">
          <button class="btn btn--gold btn--deal" type="button" data-action="deal"${canDeal ? '' : ' disabled'}>Bagikan Kartu <span class="btn-key">↵</span></button>
          <span class="dock-hint">${state.selectedBet > 0 ? `${formatMoney(state.selectedBet)} siap dimainkan` : 'Pilih chip dulu'}</span>
        </div>`;
      return;
    }

    if (game.phase === 'player_turn') {
      const actions = game.actions || { hit: false, stand: false, double: false, split: false };
      const hand = you.hands[game.activeHandIndex] || null;
      const totalText = hand ? `${hand.total.value}${hand.total.soft ? ' lembut' : ''}` : '—';
      const multi = you.hands.length > 1;
      const info = `<div class="dock-info">
        <span class="dock-label">Saldo Kamu</span>
        <strong class="dock-bankroll">${formatMoney(you.bankroll)}</strong>
        <span class="dock-sub">${multi && hand ? `Tangan <b>${game.activeHandIndex + 1}/${you.hands.length}</b> · ` : ''}Total <b>${totalText}</b>${hand ? ` · Taruhan <b>${formatMoney(hand.bet)}</b>` : ''}</span>
      </div>`;

      const doubleSub = actions.double && hand ? `×2 · ${formatMoney(hand.bet * 2)}` : doubleUnavailableReason(you, hand, rules);
      const splitSub = actions.split ? 'Pisah pasangan' : splitUnavailableReason(you, hand, rules);
      const doubleTitle = actions.double ? `Double down — taruhan menjadi ${formatMoney(hand.bet * 2)}` : doubleSub;
      const splitTitle = actions.split ? 'Pisah dua kartu menjadi dua tangan' : splitSub;
      const grid = `<div class="action-grid" role="group" aria-label="Aksi pemain">
        ${actionButton('hit', 'Hit', 'Tambah kartu', !actions.hit || busy, actions.hit ? 'Ambil satu kartu lagi' : 'Tidak tersedia')}
        ${actionButton('stand', 'Stand', 'Cukup', !actions.stand || busy, actions.stand ? 'Simpan total tangan ini' : 'Tidak tersedia')}
        ${actionButton('double', 'Double', doubleSub, !actions.double || busy, doubleTitle)}
        ${actionButton('split', 'Split', splitSub, !actions.split || busy, splitTitle)}
      </div>`;
      dom.dock.innerHTML = `${info}${grid}`;
      return;
    }

    if (game.phase === 'qoder_turn') {
      const thinking = getSeat(game, game.activeSeatId);
      if (thinking?.id === 'ai4') {
        dom.dock.innerHTML = `<div class="thinking-panel"><div class="thinking-copy">
          <span class="dock-label">Seat 04 · Claude Steady</span>
          <strong>Claude sedang menimbang pilihan</strong>
          <small>Di antara aksi yang nilainya hampir setara, Claude memilih yang paling stabil.</small>
        </div></div>`;
        return;
      }
      if (thinking?.id === 'ai3') {
        dom.dock.innerHTML = `<div class="thinking-panel"><div class="thinking-copy">
          <span class="dock-label">Seat 03 · Prisma EV</span>
          <strong>Prisma sedang membaca meja</strong>
          <small>Prisma memilih aksi berdasarkan nilai harapan.</small>
        </div></div>`;
        return;
      }
      dom.dock.innerHTML = `<div class="thinking-panel">
        <div class="thinking-orb">${Q_ICON}<span class="thinking-ring" aria-hidden="true"></span></div>
        <div class="thinking-copy">
          <span class="dock-label">Seat 02 · ${esc(qoder.engine)} Engine</span>
          <strong>Qoder sedang membaca meja<span class="dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></strong>
          <small>Algoritma Q-EDGE berjalan di server terkunci. Keputusan akan tampil di kursi Qoder.</small>
        </div>
        <div class="thinking-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      </div>`;
      return;
    }

    if (game.phase === 'dealer_turn') {
      dom.dock.innerHTML = `<div class="thinking-panel thinking-panel--dealer">
        <div class="thinking-orb thinking-orb--dealer"><span aria-hidden="true">D</span><span class="thinking-ring" aria-hidden="true"></span></div>
        <div class="thinking-copy">
          <span class="dock-label">Dealer · Meja Velvet 21</span>
          <strong>Dealer menyelesaikan tangan<span class="dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></strong>
          <small>Kartu tertutup sudah dibuka. Dealer menarik kartu sampai total 17 ke atas.</small>
        </div>
        <div class="thinking-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      </div>`;
      return;
    }

    if (game.phase === 'settled') {
      const lastBet = Number(you.lastBet) || 0;
      const maxAff = maxAffordableBet(game, you.bankroll);
      const compEligible = you.bankroll + 1e-9 < rules.minBet;
      const canAgain = !compEligible && lastBet >= rules.minBet && lastBet <= maxAff && lastBet % rules.betStep === 0;

      const info = `<div class="dock-info">
        <span class="dock-label">Saldo Kamu</span>
        <strong class="dock-bankroll">${formatMoney(you.bankroll)}</strong>
        <span class="dock-sub">Ronde <b>${game.round}</b> selesai · <b>${formatSigned(you.net)}</b></span>
      </div>`;

      const summary = `<div class="settled-summary">${game.seats.filter((seat) => seat.type !== 'empty').map((seat) => `<div class="settled-seat">
          <span class="who">${esc(seat.id === 'you' ? 'Kamu' : seat.name)}</span>
          <b class="net net--${netTone(seat.net)}">${formatSigned(seat.net)}</b>
          <small>Saldo ${formatMoney(seat.bankroll)}</small>
        </div>`).join('')}</div>`;

      let cta = '';
      if (compEligible) {
        cta = `<button class="btn btn--gold btn--deal" type="button" data-action="comp"${busy ? ' disabled' : ''}>Klaim Chip +${formatMoney(rules.compAmount)}</button>`;
      } else if (canAgain) {
        cta = `<button class="btn btn--ghost" type="button" data-action="prepare"${busy ? ' disabled' : ''}>Ubah Taruhan</button>
          <button class="btn btn--gold btn--deal" type="button" data-action="again"${busy ? ' disabled' : ''}>Main Lagi · ${formatMoney(lastBet)} <span class="btn-key">↵</span></button>`;
      } else {
        cta = `<button class="btn btn--gold btn--deal" type="button" data-action="prepare"${busy ? ' disabled' : ''}>Atur Taruhan Baru</button>`;
      }

      dom.dock.innerHTML = `${info}${summary}<div class="dock-cta dock-cta--row">${cta}</div>`;
    }
  }

  // ------------------------------------------------------------------ header + sidebar

  function renderHeader() {
    const game = state.game;
    if (!game) return;
    dom.roundChip.innerHTML = `RONDE <b>${game.round > 0 ? game.round : '—'}</b>`;
    dom.shoeChip.innerHTML = `SHOE <b>${game.shoe.remaining}</b>`;
    updateSoundButton();
  }

  function renderSidebar(prevMaxLogNum, isFirst) {
    const game = state.game;
    if (!game) return;

    const shoe = game.shoe;
    dom.shoeRemaining.textContent = String(shoe.remaining);
    const pct = Math.round(shoe.penetration * 100);
    dom.shoeMeterFill.style.width = `${Math.min(100, Math.max(0, shoe.penetration * 100)).toFixed(1)}%`;
    dom.shoeMeter.setAttribute('aria-valuenow', String(pct));
    dom.shoeUsedText.textContent = `${pct}% terpakai`;
    dom.shoeTag.textContent = shoe.needsShuffle ? 'AKAN DIACAK' : 'SEGAR';
    dom.shoeTag.classList.toggle('is-warn', Boolean(shoe.needsShuffle));
    dom.shoeMeter.title = `${shoe.remaining} dari ${shoe.totalCards} kartu tersisa. Shoe diacak ulang sebelum ronde baru saat kartu tersisa di bawah ${shoe.cutCard} kartu (25%).`;

    let maxNum = prevMaxLogNum;
    let hasNewLog = false;
    const feedItems = game.log.map((entry) => {
      const num = Number(String(entry.id).replace(/^\D+/, '')) || 0;
      if (num > maxNum) maxNum = num;
      const isNew = !isFirst && num > prevMaxLogNum;
      if (isNew) hasNewLog = true;
      const tone = VALID_TONES.has(entry.tone) ? entry.tone : 'neutral';
      const roundTag = entry.round > 0 ? `<span class="feed-round">R${entry.round}</span>` : '';
      return `<li class="feed-item feed-item--${tone}${isNew ? ' is-new' : ''}"><span class="feed-dot" aria-hidden="true"></span><span class="feed-text">${roundTag}${esc(entry.text)}</span></li>`;
    });
    dom.feedList.innerHTML = feedItems.length ? feedItems.join('') : '<li class="feed-empty">Belum ada aktivitas di meja.</li>';
    state.maxLogNum = maxNum;
    if (hasNewLog) dom.feedList.scrollTop = 0;
    dom.feedCount.textContent = String(game.log.length);

    const history = game.history || [];
    const sessionNet = history.reduce((sum, item) => sum + (Number(item.you && item.you.net) || 0), 0);
    dom.sessionNet.textContent = formatSigned(sessionNet);
    dom.sessionNet.className = `session-net session-net--${netTone(sessionNet)}`;
    dom.sessionNet.title = 'Total untung/rugi Kamu sepanjang sesi ini';

    const rows = history.map((item) => {
      const dealer = item.dealer;
      const dealerTag = dealer.blackjack ? 'BJ' : dealer.bust ? `B${dealer.total}` : String(dealer.total);
      const dealerClass = dealer.blackjack ? ' is-bj' : dealer.bust ? ' is-bust' : '';
      const dealerText = dealer.blackjack ? 'Blackjack' : dealer.bust ? `Bust ${dealer.total}` : `Dealer ${dealer.total}`;
      const title = `Ronde ${item.round} · ${dealerText} · Kamu ${formatSigned(item.you.net)} · Qoder ${formatSigned(item.qoder.net)}`;
      return `<div class="history-row" title="${esc(title)}">
        <span class="history-round">R${item.round}</span>
        <span class="history-dealer${dealerClass}">${esc(dealerTag)}</span>
        <span class="net-pill net-pill--${netTone(item.you.net)}">${formatSigned(item.you.net)}</span>
        <span class="net-pill net-pill--${netTone(item.qoder.net)}">${formatSigned(item.qoder.net)}</span>
      </div>`;
    }).join('');
    dom.historyTable.innerHTML = `<div class="history-head"><span>R</span><span>Dealer</span><span>Kamu</span><span>Qoder</span></div>${rows || '<div class="history-empty">Belum ada ronde selesai.</div>'}`;
  }

  function setConnection(connected) {
    state.connected = connected;
    if (!dom.connectionPill) return;
    dom.connectionPill.classList.toggle('is-offline', !connected);
    dom.connectionText.textContent = connected ? 'LIVE' : 'MENYAMBUNG';
  }

  // ------------------------------------------------------------------ state application

  function applyState(incoming, options = {}) {
    if (!incoming || typeof incoming.rev !== 'number') return false;
    if (!options.force && state.game && incoming.rev <= state.lastRev) return false;

    const prevGame = state.game;
    const prevPhase = prevGame ? prevGame.phase : null;
    const isFirst = !state.initialized;
    const prevMaxLogNum = state.maxLogNum;
    const you = getSeat(incoming, 'you');
    if (!you) return false;
    const rules = incoming.rules;

    let selectedBet = state.selectedBet;
    if (incoming.phase === 'betting') {
      const maxAff = maxAffordableBet(incoming, you.bankroll);
      if (prevPhase === null || prevPhase === 'settled' || prevPhase === 'loading') {
        const lastBet = Number(you.lastBet) || 0;
        selectedBet = isAffordable(incoming, you.bankroll, lastBet) && lastBet <= maxAff ? lastBet : 0;
      }
      if (selectedBet > maxAff || selectedBet < rules.minBet || selectedBet % rules.betStep !== 0) selectedBet = 0;
    } else {
      selectedBet = 0;
    }
    state.selectedBet = selectedBet;
    state.game = incoming;
    state.lastRev = incoming.rev;
    state.newCardsThisUpdate = 0;
    newCardCursor = 0;

    renderHeader();
    renderDealer();
    renderCenter();
    renderSeats();
    renderDock();
    renderSidebar(prevMaxLogNum, isFirst);
    state.initialized = true;

    if (!isFirst) {
      if (incoming.phase === 'settled' && prevPhase !== 'settled') {
        const hasBJ = you.hands.some((hand) => hand.result === 'blackjack');
        if (you.net > 0) playSfx(hasBJ ? 'blackjack' : 'win');
        else if (you.net < 0) playSfx('lose');
        else playSfx('push');
      } else if (state.newCardsThisUpdate > 0) {
        playSfx('deal');
      }
    }
    return true;
  }

  const POLL_ACTIVE_MS = 320;
  const POLL_IDLE_MS = 1200;

  async function refreshState(options = {}) {
    if (state.polling) return false;
    state.polling = true;
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (!res.ok) throw new Error('status');
      const data = await res.json();
      if (!data || typeof data.rev !== 'number') throw new Error('payload');
      if (options.force || data.rev < state.lastRev) state.lastRev = -1;
      applyState(data);
      setConnection(true);
      return true;
    } catch {
      setConnection(false);
      return false;
    } finally {
      state.polling = false;
      state.lastPollAt = Date.now();
    }
  }

  async function loadInitial() {
    const ok = await refreshState({ force: true });
    if (!ok) setTimeout(loadInitial, 1200);
  }

  async function pollTick(force = false) {
    if (document.visibilityState === 'hidden' || state.busy || state.polling || !state.initialized) return;
    const phase = state.game ? state.game.phase : null;
    const active = phase === 'qoder_turn' || phase === 'dealer_turn';
    const interval = active ? POLL_ACTIVE_MS : POLL_IDLE_MS;
    if (!force && Date.now() - state.lastPollAt < interval) return;
    await refreshState();
  }

  // ------------------------------------------------------------------ actions

  function showToast(message) {
    if (!dom.toast) return;
    dom.toast.textContent = message;
    dom.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.remove('is-visible'), 3200);
  }

  async function post(path, body) {
    if (state.busy) return null;
    state.busy = true;
    renderDock();
    let applied = false;
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body || {}),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok) {
        showToast((data && data.error && data.error.message) || 'Permintaan gagal. Coba lagi.');
        if (res.status === 409 || res.status === 404) {
          state.busy = false;
          refreshState();
        }
        return null;
      }
      state.busy = false;
      if (data && typeof data.rev === 'number') {
        applied = applyState(data);
      }
      return data;
    } catch {
      showToast('Koneksi ke meja terputus. Mencoba menyambung ulang…');
      return null;
    } finally {
      state.busy = false;
      state.lastPollAt = Date.now();
      if (!applied) renderDock();
    }
  }

  function startRound(bet) {
    const game = state.game;
    if (!game || game.phase !== 'betting' || state.busy) return;
    const you = getSeat(game, 'you');
    if (!isAffordable(game, you.bankroll, bet)) {
      showToast('Taruhan belum valid. Pilih chip dulu.');
      return;
    }
    post('/api/round/start', { bet });
  }

  function submitPlayerAction(action) {
    const game = state.game;
    if (!game || game.phase !== 'player_turn' || state.busy) return;
    const actions = game.actions || {};
    if (!actions[action]) {
      const label = { hit: 'Hit', stand: 'Stand', double: 'Double', split: 'Split' }[action] || 'Aksi';
      showToast(`${label} tidak tersedia untuk tangan ini.`);
      return;
    }
    if (action === 'stand') playSfx('click');
    post('/api/action', { action });
  }

  function handleDockAction(action, button) {
    if (state.busy) return;
    const game = state.game;
    if (!game) return;
    const rules = game.rules;
    const you = getSeat(game, 'you');

    if (action === 'chip') {
      const value = Number(button.dataset.chip);
      const maxAff = maxAffordableBet(game, you.bankroll);
      if (!Number.isFinite(value) || value <= 0) return;
      if (state.selectedBet + value > maxAff) return;
      state.selectedBet += value;
      if (state.connected) playSfx('chip');
      renderDock();
      return;
    }
    if (action === 'clear') {
      state.selectedBet = 0;
      if (state.connected) playSfx('click');
      renderDock();
      return;
    }
    if (action === 'repeat') {
      const lastBet = Number(you.lastBet) || 0;
      if (isAffordable(game, you.bankroll, lastBet)) {
        state.selectedBet = lastBet;
        if (state.connected) playSfx('chip');
        renderDock();
      }
      return;
    }
    if (action === 'deal') {
      startRound(state.selectedBet);
      return;
    }
    if (action === 'hit' || action === 'stand' || action === 'double' || action === 'split') {
      submitPlayerAction(action);
      return;
    }
    if (action === 'prepare') {
      if (state.connected) playSfx('click');
      post('/api/round/next', {});
      return;
    }
    if (action === 'again') {
      const lastBet = Number(you.lastBet) || 0;
      if (!isAffordable(game, you.bankroll, lastBet)) {
        showToast('Saldo tidak cukup untuk mengulang taruhan sebelumnya.');
        return;
      }
      post('/api/round/start', { bet: lastBet });
      return;
    }
    if (action === 'comp') {
      if (state.connected) playSfx('chip');
      post('/api/comp', {});
    }
  }

  // ------------------------------------------------------------------ rules dialog

  function openRules() {
    if (!dom.rulesDialog || state.rulesOpen) return;
    if (typeof dom.rulesDialog.showModal === 'function') {
      dom.rulesDialog.showModal();
      state.rulesOpen = true;
    } else {
      dom.rulesDialog.setAttribute('open', '');
      state.rulesOpen = true;
    }
  }

  // ------------------------------------------------------------------ events

  function bindEvents() {
    dom.btnSound.addEventListener('click', () => {
      state.soundOn = !state.soundOn;
      saveSoundPref();
      updateSoundButton();
      if (state.soundOn) {
        unlockAudio();
        playSfx('click');
      }
    });

    dom.btnRules.addEventListener('click', openRules);
    dom.rulesDialog.addEventListener('close', () => {
      state.rulesOpen = false;
    });
    dom.rulesDialog.addEventListener('click', (event) => {
      if (event.target === dom.rulesDialog) dom.rulesDialog.close();
    });

    dom.dock.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button || button.disabled) return;
      handleDockAction(button.dataset.action, button);
    });

    window.addEventListener('pointerdown', unlockAudio, { passive: true });
    window.addEventListener('keydown', unlockAudio, { passive: true });

    window.addEventListener('keydown', (event) => {
      if (state.rulesOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target && typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const interactive = target && typeof target.closest === 'function'
        ? target.closest('button, a, summary, [role="button"]')
        : null;

      if (key === 'Enter' && interactive) return;

      const game = state.game;
      if (!game) return;

      if (game.phase === 'betting') {
        if (key === 'Enter') {
          event.preventDefault();
          if (state.busy) return;
          if (state.selectedBet < game.rules.minBet) {
            showToast('Pilih chip dulu sebelum membagikan kartu.');
            return;
          }
          startRound(state.selectedBet);
        } else if (key === 'Backspace' || key === 'Delete' || key === 'c') {
          if (state.selectedBet > 0 && !state.busy) {
            event.preventDefault();
            state.selectedBet = 0;
            renderDock();
          }
        }
        return;
      }

      if (game.phase === 'player_turn') {
        const map = { h: 'hit', s: 'stand', d: 'double', p: 'split' };
        if (map[key]) {
          event.preventDefault();
          submitPlayerAction(map[key]);
        }
        return;
      }

      if (game.phase === 'settled' && key === 'Enter') {
        event.preventDefault();
        if (state.busy) return;
        const you = getSeat(game, 'you');
        const rules = game.rules;
        const lastBet = Number(you.lastBet) || 0;
        if (you.bankroll + 1e-9 < rules.minBet) {
          handleDockAction('comp', null);
        } else if (isAffordable(game, you.bankroll, lastBet)) {
          handleDockAction('again', null);
        } else {
          handleDockAction('prepare', null);
        }
      }
    });
  }

  function cacheDom() {
    dom.connectionPill = document.getElementById('connectionPill');
    dom.connectionText = document.getElementById('connectionText');
    dom.roundChip = document.getElementById('roundChip');
    dom.shoeChip = document.getElementById('shoeChip');
    dom.btnSound = document.getElementById('btnSound');
    dom.btnRules = document.getElementById('btnRules');
    dom.dealerTotal = document.getElementById('dealerTotal');
    dom.dealerCards = document.getElementById('dealerCards');
    dom.dealerStatus = document.getElementById('dealerStatus');
    dom.centerStage = document.getElementById('centerStage');
    dom.centerEyebrow = document.getElementById('centerEyebrow');
    dom.centerTitle = document.getElementById('centerTitle');
    dom.centerDetail = document.getElementById('centerDetail');
    dom.resultStrip = document.getElementById('resultStrip');
    dom.seats = document.getElementById('seats');
    dom.dock = document.getElementById('dock');
    dom.shoeTag = document.getElementById('shoeTag');
    dom.shoeRemaining = document.getElementById('shoeRemaining');
    dom.shoeMeter = document.getElementById('shoeMeter');
    dom.shoeMeterFill = document.getElementById('shoeMeterFill');
    dom.shoeUsedText = document.getElementById('shoeUsedText');
    dom.feedCount = document.getElementById('feedCount');
    dom.feedList = document.getElementById('feedList');
    dom.sessionNet = document.getElementById('sessionNet');
    dom.historyTable = document.getElementById('historyTable');
    dom.rulesDialog = document.getElementById('rulesDialog');
    dom.toast = document.getElementById('toast');
  }

  function init() {
    cacheDom();
    bindEvents();
    updateSoundButton();
    setConnection(false);
    loadInitial();
    setInterval(() => {
      pollTick();
    }, 120);
    const wake = () => {
      if (document.visibilityState !== 'hidden') pollTick(true);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
