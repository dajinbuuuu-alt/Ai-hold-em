import test from 'node:test';
import assert from 'node:assert/strict';
import { rank5, evaluate, handName, cardLabel } from '../js/poker.js';

const RANKS = { '2': 0, '3': 1, '4': 2, '5': 3, '6': 4, '7': 5, '8': 6, '9': 7, '10': 8, J: 9, Q: 10, K: 11, A: 12 };
const SUITS = { s: 0, h: 1, d: 2, c: 3 };
const hand = (text) => text.trim().split(/\s+/).map((label) => {
  const m = label.match(/^(10|[2-9JQKA])([shdc])$/);
  if (!m) throw new Error(`Bad card ${label}`);
  return SUITS[m[2]] * 13 + RANKS[m[1]];
});

test('category order from high card to royal flush', () => {
  const hands = [
    'As Kd 9c 5h 2s',
    'Kh Kd 7c 5h 2s',
    'Kh Kd 7c 7h 2s',
    'Qh Qd Qc 7h 2s',
    '9s 8d 7c 6h 5s',
    'Ah Jh 8h 5h 2h',
    'Qh Qd Qc 7c 7s',
    '4h 4d 4c 4s As',
    '9h 8h 7h 6h 5h',
    'Ah Kh Qh Jh 10h',
  ];
  let prev = -1;
  for (const h of hands) {
    const r = rank5(hand(h));
    assert.ok(r.score > prev, `${h} should beat the hand before it`);
    prev = r.score;
  }
  assert.equal(rank5(hand('Ah Kh Qh Jh 10h')).cat, 8);
  assert.equal(handName(8, [12]), 'Royal Flush');
});

test('wheel straight counts as five high and loses to six high', () => {
  const wheel = rank5(hand('As 2d 3c 4h 5s'));
  const six = rank5(hand('2s 3d 4c 5h 6s'));
  assert.equal(wheel.cat, 4);
  assert.equal(wheel.kickers[0], 3);
  assert.equal(six.kickers[0], 4);
  assert.ok(six.score > wheel.score);
  assert.equal(handName(4, wheel.kickers), 'Straight, Five high');
  assert.equal(handName(4, six.kickers), 'Straight, Two to Six');
});

test('kickers break ties', () => {
  assert.ok(rank5(hand('As Kd 9c 5h 2s')).score > rank5(hand('As Qd 9c 5h 2s')).score);
  assert.ok(rank5(hand('Kh Kd 7c 7h As')).score > rank5(hand('Kh Kd 7c 7h Qs')).score);
  assert.ok(rank5(hand('9h 9d Ac Kh 2s')).score > rank5(hand('9h 9d Ac Qh 2s')).score);
  assert.ok(rank5(hand('Qh Qd Qc As 2s')).score > rank5(hand('Qh Qd Qc Ks 2s')).score);
  assert.ok(rank5(hand('Ah Jh 8h 5h 3h')).score > rank5(hand('Ah Jh 8h 5h 2h')).score);
});

test('evaluate picks the best five of seven', () => {
  const ev = evaluate(hand('As Ks Qs Js 10s 2d 3c'));
  assert.equal(ev.name, 'Royal Flush');
  assert.equal(ev.best5.length, 5);
  assert.ok(ev.best5.every((c) => c < 52));

  const twoPair = evaluate(hand('Kh Kd 7c 7h As 2d 3c'));
  assert.equal(twoPair.name, 'Two Pair, Kings and Sevens');
  assert.equal(twoPair.kickers[2], 12); // ace kicker

  const flushHouse = evaluate(hand('As Ah Ad Ks Kh 2c 3c'));
  assert.equal(flushHouse.name, 'Full House, Aces over Kings');

  const six = evaluate(hand('9h 8h 7h 6h 5h 2h 2d'));
  assert.equal(six.name, 'Straight Flush, Five to Nine');
});

test('hand names read well', () => {
  assert.equal(handName(1, [11, 5, 3, 1]), 'Pair of Kings');
  assert.equal(handName(3, [5, 2, 0]), 'Three of a Kind, Sevens');
  assert.equal(handName(5, [12, 8, 4, 2, 0]), 'Flush, Ace high');
  assert.equal(handName(6, [11, 5]), 'Full House, Kings over Sevens');
  assert.equal(handName(7, [10, 3]), 'Four of a Kind, Queens');
  assert.equal(handName(0, [12, 10, 8, 3, 0]), 'Ace high');
  assert.equal(cardLabel(hand('10h')[0]), '10♥');
});

test('a tie on the board splits evenly', () => {
  const board = hand('As Ks Qs Js 10s');
  const a = evaluate([...board, ...hand('2c 3d')]);
  const b = evaluate([...board, ...hand('4c 5d')]);
  assert.equal(a.score, b.score);
});
