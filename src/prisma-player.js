// Prisma evaluates hit, stand and double against a dealer distribution.
// Card probabilities use an independent six-deck approximation.
const VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const WEIGHTS = VALUES.map((value) => value === 10 ? 4 : 1);

function addCard(total, soft, value) {
  let next = total + (value === 11 && total + 11 > 21 ? 1 : value);
  let nextSoft = soft || (value === 11 && total + 11 <= 21);
  if (next > 21 && nextSoft) {
    next -= 10;
    nextSoft = false;
  }
  return [next, nextSoft];
}

function dealerDistribution(up) {
  const memo = new Map();
  function finish(total, soft) {
    if (total >= 17) {
      const result = Array(23).fill(0);
      result[Math.min(total, 22)] = 1;
      return result;
    }
    const key = `${total}:${soft}`;
    if (memo.has(key)) return memo.get(key);
    const result = Array(23).fill(0);
    VALUES.forEach((value, i) => {
      const child = finish(...addCard(total, soft, value));
      child.forEach((p, outcome) => { result[outcome] += WEIGHTS[i] * p / 13; });
    });
    memo.set(key, result);
    return result;
  }
  const result = Array(23).fill(0);
  // The dealer has already checked for blackjack when showing an ace or ten.
  const holes = VALUES.map((value, i) => [value, WEIGHTS[i]])
    .filter(([value]) => !(up === 11 && value === 10) && !(up === 10 && value === 11));
  const weight = holes.reduce((sum, [, w]) => sum + w, 0);
  for (const [hole, w] of holes) {
    const start = addCard(up, up === 11, hole);
    finish(...start).forEach((p, outcome) => { result[outcome] += w * p / weight; });
  }
  return result;
}

export function choosePrismaAction({ hand, dealerUp, canHit, canStand, canDouble, canSplit }) {
  const up = dealerUp.value;
  // Split aces and eights when the table permits it. Other pairs use their total.
  if (canSplit && hand.isPair && [8, 11].includes(hand.cards[0]?.value)) return 'split';
  const dealer = dealerDistribution(up);
  function standValue(total) {
    if (total > 21) return -1;
    return dealer.reduce((sum, p, outcome) => sum + p * (
      outcome === 22 || total > outcome ? 1 : total === outcome ? 0 : -1
    ), 0);
  }
  const memo = new Map();
  function hitValue(total, soft) {
    return VALUES.reduce((sum, value, i) => {
      const [next, nextSoft] = addCard(total, soft, value);
      return sum + WEIGHTS[i] * bestValue(next, nextSoft) / 13;
    }, 0);
  }
  function bestValue(total, soft) {
    if (total >= 21) return standValue(total);
    const key = `${total}:${soft}`;
    if (!memo.has(key)) memo.set(key, Math.max(standValue(total), hitValue(total, soft)));
    return memo.get(key);
  }
  const choices = [];
  if (canStand) choices.push(['stand', standValue(hand.total)]);
  if (canHit) choices.push(['hit', hitValue(hand.total, hand.soft)]);
  if (canDouble) {
    const value = VALUES.reduce((sum, card, i) => {
      const [next] = addCard(hand.total, hand.soft, card);
      return sum + WEIGHTS[i] * standValue(next) / 13;
    }, 0);
    choices.push(['double', 2 * value]);
  }
  return choices.reduce((best, entry) => entry[1] > best[1] ? entry : best,
    choices[0] ?? ['stand', -Infinity])[0];
}

export const prismaPlayer = Object.freeze({
  name: 'Prisma',
  engine: 'Prisma EV',
  decideBet: ({ minBet }) => minBet,
  decideAction: choosePrismaAction,
});
