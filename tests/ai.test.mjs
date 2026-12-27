import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecision, describeLegal, buildDecisionMessages, buildMemoryMessages, computeHandFacts, summarizeStreetHistory, sanitizeMemoryNotes, isThinkingModel } from '../js/ai.js';
import * as E from '../js/engine.js';
import { cardLabel } from '../js/poker.js';

const makeCard = (rank, suit) => ({ '2':0,'3':1,'4':2,'5':3,'6':4,'7':5,'8':6,'9':7,'10':8,J:9,Q:10,K:11,A:12 }[rank] + { s:0,h:13,d:26,c:39 }[suit]);

test('parseDecision reads a plain JSON object', () => {
  const r = parseDecision('{"thought": "I call because the price is good.", "action": "call", "raise_to": 0}');
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { thought: 'I call because the price is good.', action: 'call', raise_to: 0 });
});

test('parseDecision reads fenced JSON and JSON inside extra text', () => {
  const fenced = parseDecision('Here is my move:\n```json\n{"thought": "Raise for value.", "action": "raise", "raise_to": 60}\n```');
  assert.equal(fenced.ok, true);
  assert.equal(fenced.value.action, 'raise');
  assert.equal(fenced.value.raise_to, 60);

  const loose = parseDecision('Sure! {"thought": "Check.", "action": "check"} hope that helps');
  assert.equal(loose.ok, true);
  assert.equal(loose.value.action, 'check');
});

test('parseDecision maps aliases and cleans raise amounts', () => {
  assert.equal(parseDecision('{"thought": "x", "action": "All-In"}').value.action, 'all_in');
  assert.equal(parseDecision('{"thought": "x", "action": "bet", "raise_to": "120 chips"}').value.action, 'raise');
  assert.equal(parseDecision('{"thought": "x", "action": "bet", "raise_to": "120 chips"}').value.raise_to, 120);
  assert.equal(parseDecision('{"action": "fold"}').value.thought, '(no explanation given)');
});

test('parseDecision rejects unknown actions and non-JSON', () => {
  assert.equal(parseDecision('I will call.').ok, false);
  assert.equal(parseDecision('{"thought": "x", "action": "dance"}').ok, false);
  assert.equal(parseDecision('').ok, false);
  assert.equal(parseDecision('[1,2,3]').ok, false);
});

test('describeLegal lists only the moves that are open', () => {
  const facing = describeLegal({ canFold: true, canCheck: false, canCall: true, callAmount: 40, toCall: 40, isAllInCall: false, canRaise: true, minRaiseTo: 60, maxRaiseTo: 1000, currentBet: 40 });
  assert.match(facing, /FOLD/);
  assert.match(facing, /CALL 40/);
  assert.match(facing, /RAISE/);
  assert.match(facing, /from 60 to 1000/);
  assert.doesNotMatch(facing, /- CHECK/);

  const open = describeLegal({ canFold: false, canCheck: true, canCall: false, toCall: 0, isAllInCall: false, canRaise: true, minRaiseTo: 20, maxRaiseTo: 400, currentBet: 0, isLastToAct: false, checkEndsHand: false });
  assert.match(open, /CHECK: pay 0; passes action/);
  assert.match(open, /BET: choose a total street bet from 20 to 400/);
  assert.doesNotMatch(open, /FOLD|RAISE/);
  assert.doesNotMatch(open, /call/);
  const lastRiver = describeLegal({ canFold: false, canCheck: true, canCall: false, toCall: 0, canRaise: false, isLastToAct: true, checkEndsHand: true, street: 'river' });
  assert.match(lastRiver, /ends the hand immediately and goes to showdown/);
});

test('river hand facts name the exact best five and shared board trips, with no draws', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  const card = (rank, suit) => ({ '2':0,'3':1,'4':2,'5':3,'6':4,'7':5,'8':6,'9':7,'10':8,J:9,Q:10,K:11,A:12 }[rank] + { s:0,h:13,d:26,c:39 }[suit]);
  st.seats[0].hole = [card('10','h'), card('4','c')];
  st.board = [card('5','s'), card('5','h'), card('2','c'), card('J','d'), card('5','d')];
  st.street = 'river';
  const facts = computeHandFacts(st, 0);
  assert.match(facts.madeHand, /Three of a Kind, Fives/);
  assert.match(facts.madeHand, /5♠ 5♥ 5♦ J♦ 10♥/);
  assert.match(facts.boardPairs, /5s ×3/);
  assert.match(facts.sharedTrips, /every player shares at least 5s ×3/);
  assert.equal(facts.remainingToDeal, 0);
  assert.match(facts.draws, /none; river is final/);
});

test('flop facts count flush and straight completion cards', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  const card = (rank, suit) => ({ '2':0,'3':1,'4':2,'5':3,'6':4,'7':5,'8':6,'9':7,'10':8,J:9,Q:10,K:11,A:12 }[rank] + { s:0,h:13,d:26,c:39 }[suit]);
  st.seats[0].hole = [card('A','s'), card('K','s')];
  st.board = [card('2','s'), card('7','s'), card('9','c')];
  st.street = 'flop';
  const flush = computeHandFacts(st, 0);
  assert.match(flush.draws, /flush outs on next card: 9/);
  st.seats[0].hole = [card('8','h'), card('9','d')];
  st.board = [card('6','c'), card('7','h'), card('2','c')];
  const straight = computeHandFacts(st, 0);
  assert.match(straight.draws, /straight outs on next card: 8/);
});

test('street history is one engine-recorded line per street', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  E.act(st, 0, { action: 'call' });
  E.act(st, 1, { action: 'call' });
  E.act(st, 2, { action: 'check' });
  const history = summarizeStreetHistory(st);
  assert.match(history.split('\n')[0], /^Pre-flop: Ana calls 20; Bob calls 10; Cid checks \(pot 60\)$/);
  assert.equal(history.split('\n').length, 2);
  assert.match(history.split('\n')[1], /^Flop /);
});

test('decision prompt shows own cards, state, and memory but never opponent hole cards', () => {
  const st = E.createMatch([{ name: 'Ana', model: 'qwen3:8b' }, { name: 'Bob', model: 'x' }, { name: 'Cid', model: 'y' }]);
  E.startHand(st);
  st.finishedHands.push({ perSeat: ['Old hand summary line'] });
  const legal = E.getLegal(st, 0);
  const msg = buildDecisionMessages({
    state: st, seat: 0, legal, memory: 'SELF: I call too much.', recentHands: [st.finishedHands[0].perSeat[0]],
  });
  assert.equal(msg[0].role, 'system');
  assert.equal(msg[1].role, 'user');
  const all = msg.map((m) => m.content).join('\n');
  for (const c of st.seats[0].hole) assert.ok(all.includes(cardLabel(c)), 'own hole card missing');
  assert.ok(all.includes('SELF: I call too much.'));
  assert.ok(all.includes('Old hand summary line'));
  assert.ok(all.includes('Hand 1 of 10'));
  assert.ok(all.includes('Pot: 30'));
  assert.ok(all.includes('Your legal actions'));
  assert.ok(all.includes('Engine hand facts:'));
  assert.ok(all.includes('Street history (engine-recorded actions):'));
  assert.ok(all.includes('all_in'));
  for (const i of [1, 2]) {
    for (const c of st.seats[i].hole) assert.ok(!all.includes(cardLabel(c)), `opponent card ${cardLabel(c)} leaked`);
  }
});

test('memory prompt carries the old notes and verified showdown hand facts', () => {
  const verified = [{ name: 'Bob', hole: [makeCard('K','s'), makeCard('K','h')], handName: 'Pair of Kings' }];
  const msg = buildMemoryMessages({ name: 'Qwen', opponents: ['Bob', 'Cid'], memory: 'SELF: tight', handSummary: 'Hand 1: showdown complete.', verifiedShowdownHands: verified });
  const all = msg.map((m) => m.content).join('\n');
  assert.ok(all.includes('SELF: tight'));
  assert.ok(all.includes('Hand 1: showdown complete.'));
  assert.ok(all.includes('BOB'));
  assert.ok(all.includes('CID'));
  assert.ok(all.includes('150 words'));
  assert.ok(all.includes('engine-verified hand facts below are authoritative'));
  assert.ok(all.includes('Pair of Kings'));
});

test('memory sanitizer replaces invented opponent hand rankings with verified facts', () => {
  const noShow = sanitizeMemoryNotes('SELF: patient\nBOB: he had quads and raised often.', { opponents: ['Bob'] });
  assert.equal(noShow, 'SELF: patient\nBOB: no hand was shown; keep notes to observed actions.');
  const shown = sanitizeMemoryNotes('BOB: he had quads and played aggressively.', {
    opponents: ['Bob'],
    verifiedShowdownHands: [{ name: 'Bob', hole: [makeCard('K','s'), makeCard('K','h')], handName: 'Pair of Kings' }],
  });
  assert.equal(shown, 'BOB: engine showed K♠ K♥; computed hand was Pair of Kings.');
});

test('only Qwen 3 runs with thinking on', () => {
  assert.equal(isThinkingModel('qwen3:8b'), true);
  assert.equal(isThinkingModel('dolphin3:8b'), false);
  assert.equal(isThinkingModel('dolphin-mistral:7b'), false);
});
