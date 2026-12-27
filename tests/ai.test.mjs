import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDecision, describeLegal, buildDecisionMessages, buildDecisionState, buildLegalActions, decideWithRetry, validateDecisionReply, validateMemoryOutput, buildMemoryMessages, computeHandFacts, summarizeStreetHistory, isThinkingModel } from '../js/ai.js';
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
  const legalActions = buildLegalActions(st, 0);
  const msg = buildDecisionMessages({ state: st, seat: 0, legalActions });
  assert.equal(msg[0].role, 'system');
  assert.equal(msg[1].role, 'user');
  const all = msg.map((m) => m.content).join('\n');
  for (const c of st.seats[0].hole) assert.ok(all.includes(cardLabel(c)), 'own hole card missing');
  assert.ok(all.includes('"hand_number": 1'));
  assert.ok(all.includes('"total_hands": 10'));
  assert.ok(all.includes('"pot_size": 30'));
  assert.ok(all.includes('"legal_actions"'));
  assert.ok(all.includes('"hole_cards"'));
  for (const i of [1, 2]) {
    for (const c of st.seats[i].hole) assert.ok(!all.includes(cardLabel(c)), `opponent card ${cardLabel(c)} leaked`);
  }
});

test('memory prompt sends only literal hand evidence and numeric counters', () => {
  const counters = { Ana: { hands_played: 1, vpip_count: 1, pfr_count: 0, three_bet_count: 0, folded_to_raise_count: 0, showdowns_won: 0 } };
  const msg = buildMemoryMessages({ actionLogLines: ['Ana calls 20'], streetsReached: ['Pre-flop'], shownCards: 'none', counters });
  const data = JSON.parse(msg[1].content);
  assert.deepEqual(Object.keys(data), ['action_log_lines', 'streets_reached', 'shown_cards', 'counters']);
  assert.deepEqual(data.action_log_lines, ['Ana calls 20']);
  assert.deepEqual(data.streets_reached, ['Pre-flop']);
  assert.equal(data.shown_cards, 'none');
  assert.equal(data.counters.Ana.vpip_count, 1);
});

test('memory validation rejects unplayed streets, long notes, and non-JSON', () => {
  const players = ['Ana', 'Bob'];
  const valid = validateMemoryOutput('{"Ana":"Called the pre-flop raise.","Bob":"Checked pre-flop."}', players, ['Pre-flop']);
  assert.equal(valid.ok, true);
  const unplayed = validateMemoryOutput('{"Ana":"Called on the flop.","Bob":"Checked pre-flop."}', players, ['Pre-flop']);
  assert.deepEqual(unplayed.rejected, ['Ana']);
  assert.ok(unplayed.notes.Bob);
  const long = validateMemoryOutput(JSON.stringify({ Ana: Array(26).fill('word').join(' '), Bob: 'Checked pre-flop.' }), players, ['Pre-flop']);
  assert.deepEqual(long.rejected, ['Ana']);
  assert.equal(validateMemoryOutput('not json', players, ['Pre-flop']).ok, false);
});

test('legal sizing menu suppresses deep weak ace shoves and gates all-in correctly', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  st.seats[0].hole = [makeCard('A','s'), makeCard('2','d')];
  let actions = buildLegalActions(st, 0);
  assert.deepEqual(actions.filter((a) => a.key.startsWith('raise_')).map((a) => [a.key, a.amount]), [['raise_3x', 60], ['raise_pot', 70]]);
  assert.ok(!actions.some((a) => a.key === 'all_in'));
  const block = buildDecisionState(st, 0, actions);
  assert.equal(block.street, 'Pre-flop');
  assert.deepEqual(block.board_cards, []);
  assert.equal(block.position, 'BTN');
  assert.equal(block.stack_in_bb, 50);
  assert.ok(Array.isArray(block.legal_actions));
  assert.equal(actions.find((a) => a.key === 'call').amount, E.getLegal(st, 0).toCall);
  st.seats[0].hole = [makeCard('A','s'), makeCard('A','h')];
  assert.ok(buildLegalActions(st, 0).some((a) => a.key === 'all_in'));
  for (const hole of [
    [makeCard('J','s'), makeCard('J','h')],
    [makeCard('A','s'), makeCard('K','s')],
    [makeCard('A','s'), makeCard('K','d')],
  ]) {
    st.seats[0].hole = hole;
    assert.ok(buildLegalActions(st, 0).some((a) => a.key === 'all_in'));
  }

  const short = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  short.seats[0].stack = 300;
  E.startHand(short);
  short.seats[0].hole = [makeCard('A','s'), makeCard('2','d')];
  assert.ok(buildLegalActions(short, 0).some((a) => a.key === 'all_in'));
});

test('post-flop menu is discrete and marks heads-up big blind acting first', () => {
  const headsUp = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  headsUp.seats[2].stack = 0;
  E.startHand(headsUp);
  E.act(headsUp, headsUp.toAct, { action: 'call' });
  E.act(headsUp, headsUp.toAct, { action: 'call' });
  headsUp.seats[headsUp.toAct].hole = [makeCard('2','s'), makeCard('7','d')];
  const state = buildDecisionState(headsUp, headsUp.toAct);
  assert.equal(headsUp.street, 'flop');
  assert.equal(state.position, 'BB');
  assert.equal(state.acts_first_postflop, true);
  assert.deepEqual(state.legal_actions.map((a) => a.key), ['check', 'bet_half_pot', 'bet_pot']);
  assert.ok(!state.legal_actions.some((a) => a.key === 'fold'), 'fold is not offered when checking is free');
});

test('decision reply must use a menu key and retries once before pot-odds fallback', async () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  const actions = buildLegalActions(st, 0);
  const first = validateDecisionReply('{"thought":"x","action":"raise_to_900"}', actions, st, 0);
  assert.equal(first.ok, false);
  const oversized = validateDecisionReply('{"thought":"x","action":"raise_pot"}', [{ key: 'raise_pot', amount: 1000, mode: 'raise' }], st, 0);
  assert.equal(oversized.ok, false);
  let calls = 0;
  const retried = await decideWithRetry({
    legalActions: actions, state: st, seatIndex: 0, potOddsPct: 30,
    ask: async (correction) => { calls++; return calls === 1 ? { content: 'not json' } : { content: '{"thought":"I call.","action":"call"}' }; },
  });
  assert.equal(calls, 2);
  assert.equal(retried.action, 'call');

  calls = 0;
  const fallback = await decideWithRetry({
    legalActions: actions, state: st, seatIndex: 0, potOddsPct: 40,
    ask: async () => { calls++; return { content: 'not json' }; },
  });
  assert.equal(calls, 2);
  assert.equal(fallback.action, 'fold');
  assert.equal(fallback.fallback, true);
});

test('only Qwen 3 runs with thinking on', () => {
  assert.equal(isThinkingModel('qwen3:8b'), true);
  assert.equal(isThinkingModel('dolphin3:8b'), false);
  assert.equal(isThinkingModel('dolphin-mistral:7b'), false);
});

test('decision state includes street history, hand code, board-pair warning, check outcomes, and scoped weak-ace rule', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  st.seats[0].hole = [makeCard('J', 'd'), makeCard('2', 's')];
  const noAceMsg = buildDecisionMessages({ state: st, seat: 0 });
  assert.doesNotMatch(noAceMsg[0].content, /weak offsuit ace|A2o-A9o/i);
  assert.doesNotMatch(noAceMsg[0].content, /I check to see the next card/i);
  const preState = buildDecisionState(st, 0);
  assert.equal(preState.hole_hand_type, 'J2o');
  assert.ok(Array.isArray(preState.street_history) && preState.street_history.length === 1);

  st.seats[0].hole = [makeCard('A', 's'), makeCard('5', 'd')];
  const weakAceMsg = buildDecisionMessages({ state: st, seat: 0 });
  assert.match(weakAceMsg[0].content, /weak offsuit ace/i);

  st.seats[0].hole = [makeCard('8', 'h'), makeCard('A', 'h')];
  assert.equal(buildDecisionState(st, 0).hole_hand_type, 'A8s');
  assert.doesNotMatch(buildDecisionMessages({ state: st, seat: 0 })[0].content, /weak offsuit ace/i);

  st.seats[0].hole = [makeCard('10', 'd'), makeCard('7', 'h')];
  st.board = [makeCard('K', 'h'), makeCard('8', 'd'), makeCard('8', 's')];
  st.street = 'flop';
  const pairedFacts = computeHandFacts(st, 0);
  assert.match(pairedFacts.sharedBoardHand, /every player shares the board pair of 8s ×2/i);
  assert.equal(pairedFacts.sharedTrips, '');
});

test('short-stack all-in pot odds exclude unwinnable side pots and do not duplicate call/all_in', () => {
  const st = E.createMatch([{ name: 'Ana' }, { name: 'Bob' }, { name: 'Cid' }]);
  E.startHand(st);
  // Ana faces a 500 bet with only 50 chips left (uncalled 450 cannot be won).
  st.seats[0].committed = 50;
  st.seats[0].bet = 50;
  st.seats[0].stack = 50;
  st.seats[1].committed = 500;
  st.seats[1].bet = 500;
  st.seats[1].stack = 500;
  st.seats[2].folded = true;
  st.seats[2].committed = 0;
  st.seats[2].bet = 0;
  st.pot = 550;
  st.currentBet = 500;
  st.toAct = 0;
  const actions = buildLegalActions(st, 0);
  assert.equal(actions.filter((a) => a.key === 'all_in').length, 0);
  const call = actions.find((a) => a.key === 'call');
  assert.equal(call.all_in, true);
  const dState = buildDecisionState(st, 0, actions);
  assert.equal(dState.pay_amount, 50);
  assert.equal(dState.is_all_in_call, true);
  assert.equal(dState.pot_odds_pct, 25);

  // Tiny stack (<= 1 BB) facing check offers all_in instead of mislabeled bet_half_pot.
  st.seats[0].stack = 2;
  st.seats[0].bet = 0;
  st.seats[1].bet = 0;
  st.seats[1].allIn = false;
  st.currentBet = 0;
  st.pot = 120;
  st.street = 'turn';
  const tinyActions = buildLegalActions(st, 0);
  assert.deepEqual(tinyActions.map((a) => a.key), ['check', 'all_in']);
});
