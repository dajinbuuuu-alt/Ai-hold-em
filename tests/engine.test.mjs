import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';
import { BLIND_SCHEDULE, blindsForHand } from '../js/engine.js';
import { cardLabel } from '../js/poker.js';

const RANKS = { '2': 0, '3': 1, '4': 2, '5': 3, '6': 4, '7': 5, '8': 6, '9': 7, '10': 8, J: 9, Q: 10, K: 11, A: 12 };
const SUITS = { s: 0, h: 1, d: 2, c: 3 };
const c = (label) => {
  const m = label.match(/^(10|[2-9JQKA])([shdc])$/);
  if (!m) throw new Error(`Bad card ${label}`);
  return SUITS[m[2]] * 13 + RANKS[m[1]];
};

const newMatch = (rules = {}) => E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }], rules);
const total = (st) => st.seats.reduce((n, s) => n + s.stack, 0) + st.pot;

test('blinds, button and first to act', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(st.button, 0);
  assert.deepEqual(st.blinds, { sb: 1, bb: 2 });
  assert.equal(st.seats[1].stack, 990);
  assert.equal(st.seats[2].stack, 980);
  assert.equal(st.seats[0].stack, 1000);
  assert.equal(st.pot, 30);
  assert.equal(st.currentBet, 20);
  assert.equal(st.toAct, 0);

  const cards = [...st.seats[0].hole, ...st.seats[1].hole, ...st.seats[2].hole];
  assert.equal(cards.length, 6);
  assert.equal(new Set(cards).size, 6);
  assert.equal(new Set([...cards, ...st.deck]).size, 52);
});

test('everyone folds: big blind wins the pot without a showdown', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'fold' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'fold' }).ok, true);
  assert.equal(st.phase, 'handover');
  assert.equal(st.handResult.reason, 'fold');
  assert.equal(st.seats[2].stack, 1010);
  assert.equal(st.seats[2].won, 30);
  assert.equal(total(st), 3000);
});

test('check-down to showdown reveals hands and keeps the chips whole', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'check' }).ok, true);
  assert.equal(st.street, 'flop');
  assert.equal(st.board.length, 3);
  assert.equal(st.toAct, 1);
  assert.equal(st.pot, 60);
  for (let round = 0; round < 3; round++) {
    assert.equal(E.act(st, 1, { action: 'check' }).ok, true);
    assert.equal(E.act(st, 2, { action: 'check' }).ok, true);
    assert.equal(E.act(st, 0, { action: 'check' }).ok, true);
  }
  assert.equal(st.phase, 'handover');
  assert.equal(st.handResult.wentToShowdown, true);
  assert.equal(st.handResult.reveals.length, 3);
  assert.equal(st.handResult.pots[0].amount, 60);
  assert.ok(st.handResult.pots[0].winners.length >= 1 && st.handResult.pots[0].winners.length <= 3);
  assert.deepEqual(st.seats.map((s) => s.stats.hands_played), [1, 1, 1]);
  for (let i = 0; i < st.seats.length; i++) assert.equal(st.seats[i].stats.showdowns_won, st.handResult.winners.includes(i) ? 1 : 0);
  assert.equal(total(st), 3000);
});

test('match counters record VPIP, PFR, three-bets, and folds to a raise', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'raise', raise_to: 60 }).ok, true);
  assert.equal(E.act(st, 1, { action: 'raise', raise_to: 180 }).ok, true);
  assert.equal(E.act(st, 2, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 0, { action: 'fold' }).ok, true);
  assert.deepEqual(st.seats[0].stats, { hands_played: 1, vpip_count: 1, pfr_count: 1, three_bet_count: 0, folded_to_raise_count: 1, showdowns_won: 0 });
  assert.deepEqual(st.seats[1].stats, { hands_played: 1, vpip_count: 1, pfr_count: 1, three_bet_count: 1, folded_to_raise_count: 0, showdowns_won: 0 });
});

test('10-hand blind schedule escalates at the requested hands', () => {
  assert.deepEqual(BLIND_SCHEDULE.map(({ smallBlind, bigBlind }) => [smallBlind, bigBlind]), [[10,20],[25,50],[50,100],[100,200]]);
  assert.deepEqual([1,3,4,6,7,8,9,10].map((hand) => [blindsForHand(hand).smallBlind, blindsForHand(hand).bigBlind]), [[10,20],[10,20],[25,50],[25,50],[50,100],[50,100],[100,200],[100,200]]);
  const st = newMatch();
  for (let hand = 1; hand <= 4; hand++) {
    E.startHand(st);
    if (hand < 4) {
      E.act(st, st.toAct, { action: 'fold' });
      if (st.phase === 'betting') E.act(st, st.toAct, { action: 'fold' });
      if (st.phase === 'betting') E.act(st, st.toAct, { action: 'fold' });
      // restore chips because this test checks the scheduled blind levels, not a bust-out.
      for (const seat of st.seats) seat.stack = 1000;
    }
  }
  assert.equal(st.blindAmounts.bigBlind, 50);
  assert.equal(st.currentBet, 50);
});

test('a raise below the minimum is lifted to the minimum raise', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'raise', raise_to: 25 }).ok, true);
  assert.equal(st.currentBet, 40);
  assert.equal(st.seats[0].stack, 960);
  assert.equal(E.getLegal(st, 1).minRaiseTo, 60);
});

test('illegal raises and out-of-turn moves change nothing', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'raise', raise_to: 20 }).ok, false);
  assert.equal(E.act(st, 0, { action: 'raise' }).ok, false);
  assert.equal(E.act(st, 0, { action: 'teleport' }).ok, false);
  assert.equal(st.seats[0].stack, 1000);
  assert.equal(st.currentBet, 20);
  assert.equal(st.toAct, 0);
  assert.equal(E.act(st, 1, { action: 'call' }).ok, false);
});

test('a raise at or above the stack is all in', () => {
  const st = newMatch();
  E.startHand(st);
  const r = E.act(st, 0, { action: 'raise', raise_to: 5000 });
  assert.equal(r.ok, true);
  assert.equal(st.currentBet, 1000);
  assert.equal(st.seats[0].stack, 0);
  assert.equal(st.seats[0].allIn, true);
});

test('a short all-in raise does not reopen betting for seats that already acted', () => {
  const st = newMatch();
  st.seats[2].stack = 30;
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'all_in' }).ok, true);
  assert.equal(st.currentBet, 30);
  assert.equal(st.toAct, 0);
  const legal0 = E.getLegal(st, 0);
  assert.equal(legal0.canRaise, false);
  assert.equal(legal0.callAmount, 10);
  assert.equal(E.act(st, 0, { action: 'raise', raise_to: 100 }).ok, false);
  assert.equal(E.act(st, 0, { action: 'call' }).ok, true);
  assert.equal(E.getLegal(st, 1).canRaise, false);
  assert.equal(E.act(st, 1, { action: 'call' }).ok, true);
  assert.equal(st.street, 'flop');
  assert.equal(st.pot, 90);
  assert.equal(st.seats[2].allIn, true);
  assert.equal(total(st), 2030); // 1000 + 1000 + the short stack of 30
});

test('fold is unavailable when checking is free, and last river check ends at showdown', () => {
  const st = newMatch();
  E.startHand(st);
  assert.equal(E.act(st, 0, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'check' }).ok, true);
  assert.equal(E.getLegal(st, st.toAct).canFold, false);
  assert.equal(E.act(st, st.toAct, { action: 'fold' }).ok, false);
  while (st.street !== 'river') {
    for (let k = 0; k < 3 && st.phase === 'betting'; k++) E.act(st, st.toAct, { action: 'check' });
  }
  while (st.phase === 'betting') {
    const i = st.toAct;
    const legal = E.getLegal(st, i);
    if (legal.isLastToAct) {
      assert.equal(legal.checkEndsHand, true);
      assert.equal(E.act(st, i, { action: 'check' }).ok, true);
      assert.equal(st.phase, 'handover');
      assert.equal(st.handResult.reason, 'showdown');
      break;
    }
    assert.equal(legal.canFold, false);
    E.act(st, i, { action: 'check' });
  }
});

test('three-way all in builds a main pot and a side pot', () => {
  const st = newMatch();
  st.seats[0].stack = 100;
  st.seats[1].stack = 300;
  st.seats[2].stack = 1000;
  E.startHand(st);
  st.seats[0].hole = [c('As'), c('Ah')];
  st.seats[1].hole = [c('Ks'), c('Kh')];
  st.seats[2].hole = [c('Qs'), c('Qh')];
  st.deck = [c('Jc'), c('9s'), c('7h'), c('3d'), c('2c')];
  assert.equal(E.act(st, 0, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'call' }).ok, true);
  assert.equal(st.phase, 'handover');
  assert.equal(st.board.length, 5);
  assert.deepEqual(st.handResult.pots.map((p) => p.amount), [300, 400]);
  assert.deepEqual(st.handResult.pots[0].winners, [0]);
  assert.deepEqual(st.handResult.pots[1].winners, [1]);
  assert.deepEqual(st.seats.map((s) => s.stack), [300, 400, 700]);
  assert.equal(total(st), 1400);
});

test('an uncalled bet returns before the pot is split', () => {
  const st = newMatch();
  st.seats[0].stack = 100;
  st.seats[2].stack = 1900;
  E.startHand(st);
  st.deck = [c('2c'), c('3d'), c('4h'), c('5s'), c('7c')];
  assert.equal(E.act(st, 0, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'fold' }).ok, true);
  assert.equal(st.phase, 'handover');
  assert.equal(st.handResult.wentToShowdown, true);
  assert.deepEqual(st.handResult.pots.map((p) => p.amount), [60, 160]);
  assert.equal(st.seats[2].stack, 1880);
  assert.equal(total(st), 3000);
  assert.ok(st.seats[1].stack >= 900);
});

test('a tied board splits the pot three ways', () => {
  const st = newMatch();
  E.startHand(st);
  st.deck = [c('As'), c('Ks'), c('Qs'), c('Js'), c('10s')];
  E.act(st, 0, { action: 'call' });
  E.act(st, 1, { action: 'call' });
  E.act(st, 2, { action: 'check' });
  for (let round = 0; round < 3; round++) {
    E.act(st, 1, { action: 'check' });
    E.act(st, 2, { action: 'check' });
    E.act(st, 0, { action: 'check' });
  }
  assert.equal(st.phase, 'handover');
  assert.equal(st.handResult.reason, 'showdown');
  assert.equal(st.handResult.pots.length, 1);
  assert.equal(st.handResult.pots[0].amount, 60);
  assert.equal(st.handResult.pots[0].winners.length, 3);
  assert.match(st.handResult.pots[0].handName, /Royal Flush|Straight Flush/);
  assert.deepEqual(st.seats.map((s) => s.stack), [1000, 1000, 1000]);
});

test('after a bust, the dealer posts the small blind heads-up and acts first', () => {
  const st = newMatch();
  E.startHand(st);
  E.act(st, 0, { action: 'fold' });
  E.act(st, 1, { action: 'fold' });
  st.seats[0].stack = 1400;
  st.seats[1].stack = 1600;
  st.seats[2].stack = 0;
  E.startHand(st);
  assert.equal(st.handNumber, 2);
  assert.equal(st.button, 1);
  assert.deepEqual(st.blinds, { sb: 1, bb: 0 });
  assert.equal(st.seats[1].stack, 1590);
  assert.equal(st.seats[0].stack, 1380);
  assert.equal(st.seats[2].inHand, false);
  assert.equal(st.toAct, 1);
});

test('a model with all the chips wins the match at once', () => {
  const st = newMatch();
  st.seats[0].stack = 700;
  st.seats[1].stack = 700;
  st.seats[2].stack = 1600;
  E.startHand(st);
  st.seats[0].hole = [c('Ks'), c('Kh')];
  st.seats[1].hole = [c('Qs'), c('Qh')];
  st.seats[2].hole = [c('As'), c('Ah')];
  st.deck = [c('Jc'), c('9s'), c('7h'), c('3d'), c('2c')];
  assert.equal(E.act(st, 0, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 1, { action: 'all_in' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'call' }).ok, true);
  assert.equal(st.phase, 'matchover');
  assert.equal(st.seats[2].stack, 3000);
  assert.deepEqual(st.matchResult.champions, [2]);
  assert.match(st.matchResult.text, /Cid/);
});

test('after the last hand the chip leader wins the match', () => {
  const st = newMatch({ maxHands: 1 });
  E.startHand(st);
  E.act(st, 0, { action: 'fold' });
  E.act(st, 1, { action: 'fold' });
  assert.equal(st.phase, 'matchover');
  assert.deepEqual(st.matchResult.champions, [2]);
  assert.equal(st.matchResult.text, 'Cid wins the match with 1010 chips');
});

test('hand summaries hide hole cards that were never shown', () => {
  const st = newMatch();
  E.startHand(st);
  const cidCards = st.seats[2].hole.map(cardLabel);
  E.act(st, 0, { action: 'fold' });
  E.act(st, 1, { action: 'fold' });
  const hand = st.finishedHands[0];
  assert.match(hand.perSeat[2], /you \(Cid\) held/);
  for (const card of cidCards) assert.ok(hand.perSeat[2].includes(card));
  const anaCards = st.seats[0].hole.map(cardLabel);
  for (const card of cidCards.filter((x) => !anaCards.includes(x))) {
    assert.ok(!hand.perSeat[0].includes(card), `Ana's summary must not show ${card}`);
  }
  assert.match(hand.perSeat[0], /no cards were shown/);
});

test('a hand that cannot be bet runs out when only one seat can still put chips in', () => {
  const st = newMatch();
  st.seats[1].stack = 10; // small blind will be all in for 10
  st.seats[2].stack = 1990;
  E.startHand(st);
  assert.deepEqual(st.blinds, { sb: 1, bb: 2 });
  assert.equal(st.seats[1].allIn, true);
  // Ana (button) and Cid (big blind) still act; fold both ends the hand for Cid.
  assert.equal(E.act(st, 0, { action: 'call' }).ok, true);
  assert.equal(E.act(st, 2, { action: 'check' }).ok, true);
  assert.equal(st.street, 'flop');
  assert.equal(st.board.length, 3);
  assert.equal(total(st), 3000);
});
