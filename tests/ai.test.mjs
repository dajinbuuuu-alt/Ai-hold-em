import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecision, describeLegal, buildDecisionMessages, buildMemoryMessages, isThinkingModel } from '../js/ai.js';
import * as E from '../js/engine.js';
import { cardLabel } from '../js/poker.js';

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
  const facing = describeLegal({ canCheck: false, canCall: true, callAmount: 40, isAllInCall: false, canRaise: true, minRaiseTo: 60, maxRaiseTo: 1000, currentBet: 40 });
  assert.match(facing, /fold/);
  assert.match(facing, /call 40/);
  assert.match(facing, /raise to X/);
  assert.match(facing, /from 60 to 1000/);
  assert.doesNotMatch(facing, /- check/);

  const open = describeLegal({ canCheck: true, canCall: false, callAmount: 0, isAllInCall: false, canRaise: false, minRaiseTo: null, maxRaiseTo: null, currentBet: 0 });
  assert.match(open, /- check/);
  assert.doesNotMatch(open, /call/);
  assert.doesNotMatch(open, /raise/);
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
  assert.ok(all.includes('all_in'));
  for (const i of [1, 2]) {
    for (const c of st.seats[i].hole) assert.ok(!all.includes(cardLabel(c)), `opponent card ${cardLabel(c)} leaked`);
  }
});

test('memory prompt carries the old notes and the hand summary', () => {
  const msg = buildMemoryMessages({ name: 'Qwen', opponents: ['Bob', 'Cid'], memory: 'SELF: tight', handSummary: 'Hand 1: you folded.' });
  const all = msg.map((m) => m.content).join('\n');
  assert.ok(all.includes('SELF: tight'));
  assert.ok(all.includes('Hand 1: you folded.'));
  assert.ok(all.includes('BOB'));
  assert.ok(all.includes('CID'));
  assert.ok(all.includes('150 words'));
});

test('only Qwen 3 runs with thinking on', () => {
  assert.equal(isThinkingModel('qwen3:8b'), true);
  assert.equal(isThinkingModel('dolphin3:8b'), false);
  assert.equal(isThinkingModel('dolphin-mistral:7b'), false);
});
