// js/poker.js — card model, deck, and best-5-of-7 hand evaluation.
// A card is an integer 0..51: rank = c % 13 (0 = 2 ... 12 = Ace), suit = (c / 13) | 0.

export const RANK_CHARS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const SUITS = ['♠', '♥', '♦', '♣'];
const RANK_WORDS = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const RANK_PLURALS = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];
export const CATEGORY_NAMES = ['High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House', 'Four of a Kind', 'Straight Flush'];

export const rankOf = (c) => c % 13;
export const suitOf = (c) => (c / 13) | 0;
export const isRed = (c) => suitOf(c) === 1 || suitOf(c) === 2;
export const cardLabel = (c) => RANK_CHARS[rankOf(c)] + SUITS[suitOf(c)];

export function freshDeck() {
  return Array.from({ length: 52 }, (_, i) => i);
}

export function randomInt(n) {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] % n;
}

export function shuffle(deck, rand = randomInt) {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// Rank of exactly five cards. score packs category and kickers in base 15, so a
// larger score always wins.
export function rank5(cards) {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const suits = cards.map(suitOf);
  const flush = suits.every((s) => s === suits[0]);
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const uniq = [...new Set(ranks)];
  let straightHigh = -1;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq[0] === 12 && uniq[1] === 3 && uniq[4] === 0) straightHigh = 3; // A-2-3-4-5 wheel
  }
  let cat;
  let kickers;
  if (flush && straightHigh >= 0) [cat, kickers] = [8, [straightHigh]];
  else if (groups[0][1] === 4) [cat, kickers] = [7, [groups[0][0], groups[1][0]]];
  else if (groups[0][1] === 3 && groups[1][1] === 2) [cat, kickers] = [6, [groups[0][0], groups[1][0]]];
  else if (flush) [cat, kickers] = [5, ranks];
  else if (straightHigh >= 0) [cat, kickers] = [4, [straightHigh]];
  else if (groups[0][1] === 3) [cat, kickers] = [3, [groups[0][0], groups[1][0], groups[2][0]]];
  else if (groups[0][1] === 2 && groups[1][1] === 2) [cat, kickers] = [2, [groups[0][0], groups[1][0], groups[2][0]]];
  else if (groups[0][1] === 2) [cat, kickers] = [1, [groups[0][0], groups[1][0], groups[2][0], groups[3][0]]];
  else [cat, kickers] = [0, ranks];
  let score = cat;
  for (let k = 0; k < 5; k++) score = score * 15 + (kickers[k] ?? 0);
  return { score, cat, kickers };
}

export function handName(cat, kickers) {
  switch (cat) {
    case 8:
      if (kickers[0] === 12) return 'Royal Flush';
      return kickers[0] === 3 ? 'Straight Flush, Five high' : `Straight Flush, ${RANK_WORDS[kickers[0] - 4]} to ${RANK_WORDS[kickers[0]]}`;
    case 7:
      return `Four of a Kind, ${RANK_PLURALS[kickers[0]]}`;
    case 6:
      return `Full House, ${RANK_PLURALS[kickers[0]]} over ${RANK_PLURALS[kickers[1]]}`;
    case 5:
      return `Flush, ${RANK_WORDS[kickers[0]]} high`;
    case 4:
      return kickers[0] === 3 ? 'Straight, Five high' : `Straight, ${RANK_WORDS[kickers[0] - 4]} to ${RANK_WORDS[kickers[0]]}`;
    case 3:
      return `Three of a Kind, ${RANK_PLURALS[kickers[0]]}`;
    case 2:
      return `Two Pair, ${RANK_PLURALS[kickers[0]]} and ${RANK_PLURALS[kickers[1]]}`;
    case 1:
      return `Pair of ${RANK_PLURALS[kickers[0]]}`;
    default:
      return `${RANK_WORDS[kickers[0]]} high`;
  }
}

function combosFor(n) {
  const out = [];
  const cur = [];
  const pick = (start) => {
    if (cur.length === 5) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= n - (5 - cur.length); i++) {
      cur.push(i);
      pick(i + 1);
      cur.pop();
    }
  };
  pick(0);
  return out;
}

// Best five-card hand from 5 to 7 cards.
export function evaluate(cards) {
  if (cards.length < 5 || cards.length > 7) throw new Error('evaluate needs 5 to 7 cards');
  const combos = cards.length === 5 ? [[0, 1, 2, 3, 4]] : combosFor(cards.length);
  let best = null;
  let bestCards = null;
  for (const idx of combos) {
    const five = idx.map((k) => cards[k]);
    const r = rank5(five);
    if (!best || r.score > best.score) {
      best = r;
      bestCards = five;
    }
  }
  return { score: best.score, cat: best.cat, kickers: best.kickers, name: handName(best.cat, best.kickers), best5: bestCards };
}
