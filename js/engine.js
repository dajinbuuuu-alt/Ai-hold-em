// js/engine.js — No-Limit Texas Hold'em rules for a 3-seat table (2 when one seat is out).
// The engine mutates one plain state object; the UI only reads it.

import { freshDeck, shuffle, evaluate, cardLabel } from './poker.js';

export const RULES = { startingStack: 1000, smallBlind: 10, bigBlind: 20, maxHands: 10 };
export const BLIND_SCHEDULE = [
  { firstHand: 1, lastHand: 3, smallBlind: 10, bigBlind: 20 },
  { firstHand: 4, lastHand: 6, smallBlind: 25, bigBlind: 50 },
  { firstHand: 7, lastHand: 8, smallBlind: 50, bigBlind: 100 },
  { firstHand: 9, lastHand: 10, smallBlind: 100, bigBlind: 200 },
];
export const STREETS = ['preflop', 'flop', 'turn', 'river'];
export const STREET_LABELS = { preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River' };

export function blindsForHand(handNumber) {
  return BLIND_SCHEDULE.find((level) => handNumber >= level.firstHand && handNumber <= level.lastHand)
    || BLIND_SCHEDULE[BLIND_SCHEDULE.length - 1];
}

const emptyStats = () => ({ hands_played: 0, vpip_count: 0, pfr_count: 0, three_bet_count: 0, folded_to_raise_count: 0, showdowns_won: 0 });

export function createMatch(players, rules = {}) {
  const r = { ...RULES, ...rules };
  return {
    rules: r,
    seats: players.map((p, seat) => ({
      seat,
      name: p.name,
      model: p.model ?? p.name,
      stack: r.startingStack,
      hole: [],
      bet: 0,
      committed: 0,
      won: 0,
      folded: false,
      allIn: false,
      acted: false,
      inHand: false,
      revealed: false,
      handName: '',
      score: 0,
      lastAction: null,
      lastThought: '',
      thinking: '',
      raw: '',
      stats: emptyStats(),
      vpipThisHand: false,
      pfrThisHand: false,
      threeBetThisHand: false,
    })),
    totalChips: r.startingStack * players.length,
    button: -1,
    blinds: null,
    blindAmounts: blindsForHand(1),
    preflopRaiseCount: 0,
    streetRaiseCount: 0,
    handNumber: 0,
    phase: 'idle', // idle | betting | handover | matchover
    street: null,
    board: [],
    deck: [],
    pot: 0,
    currentBet: 0,
    lastRaiseSize: r.bigBlind,
    toAct: null,
    log: [],
    handLog: [],
    finishedHands: [],
    handResult: null,
    matchResult: null,
  };
}

// ---------- helpers ----------

function logLine(state, seat, text) {
  const entry = { hand: state.handNumber, street: state.street, pot: state.pot, seat, text };
  state.log.push(entry);
  state.handLog.push(entry);
  return entry;
}

const liveSeats = (state) => state.seats.filter((s) => s.inHand && !s.folded);
const actorsLeft = (state) => state.seats.filter((s) => s.inHand && !s.folded && !s.allIn);

function nextSeat(state, from, pred) {
  const n = state.seats.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + k) % n) + n) % n;
    if (pred(state.seats[i])) return i;
  }
  return null;
}

function needsAction(state, i) {
  const s = state.seats[i];
  return s.inHand && !s.folded && !s.allIn && (s.bet < state.currentBet || !s.acted);
}

function nextActor(state, from) {
  return nextSeat(state, from, (s) => needsAction(state, s.seat));
}

function postBlind(state, i, amount, label) {
  if (amount <= 0) return;
  const s = state.seats[i];
  s.stack -= amount;
  s.bet += amount;
  s.committed += amount;
  state.pot += amount;
  if (s.stack === 0) s.allIn = true;
  s.lastAction = `${label} ${amount}`;
  logLine(state, i, `posts the ${label} ${amount}${s.allIn ? ' (all in)' : ''}`);
}

// ---------- starting a hand ----------

export function startHand(state) {
  const r = state.rules;
  state.handNumber += 1;
  state.blindAmounts = blindsForHand(state.handNumber);
  state.preflopRaiseCount = 0;
  state.streetRaiseCount = 0;
  state.phase = 'betting';
  state.street = 'preflop';
  state.board = [];
  state.pot = 0;
  state.currentBet = 0;
  state.lastRaiseSize = state.blindAmounts.bigBlind;
  state.toAct = null;
  state.handLog = [];
  state.handResult = null;
  state.deck = shuffle(freshDeck());

  for (const s of state.seats) {
    Object.assign(s, {
      bet: 0, committed: 0, won: 0, folded: false, allIn: false, acted: false,
      revealed: false, hole: [], handName: '', score: 0,
      lastAction: null, lastThought: '', thinking: '', raw: '',
      vpipThisHand: false, pfrThisHand: false, threeBetThisHand: false,
    });
    s.inHand = s.stack > 0;
    if (!s.inHand) s.folded = true;
    if (s.inHand) s.stats.hands_played++;
  }

  state.button = nextSeat(state, state.button, (s) => s.stack > 0);
  if (state.button === null) throw new Error('No seat has chips');
  const inHandCount = state.seats.filter((s) => s.inHand).length;
  if (inHandCount < 2) throw new Error('Need at least two seats with chips');

  let sb;
  let bb;
  if (inHandCount === 2) {
    // Heads-up: the dealer posts the small blind and acts first before the flop.
    sb = state.button;
    bb = nextSeat(state, state.button, (s) => s.inHand);
  } else {
    sb = nextSeat(state, state.button, (s) => s.inHand);
    bb = nextSeat(state, sb, (s) => s.inHand);
  }
  state.blinds = { sb, bb };

  const { smallBlind, bigBlind } = state.blindAmounts;
  logLine(state, null, `Hand ${state.handNumber} of ${r.maxHands} — dealer: ${state.seats[state.button].name} — blinds ${smallBlind}/${bigBlind}`);
  postBlind(state, sb, Math.min(smallBlind, state.seats[sb].stack), 'small blind');
  postBlind(state, bb, Math.min(bigBlind, state.seats[bb].stack), 'big blind');
  state.currentBet = bigBlind;
  state.lastRaiseSize = bigBlind;

  let cursor = state.button;
  for (let round = 0; round < 2; round++) {
    for (let k = 0; k < inHandCount; k++) {
      cursor = nextSeat(state, cursor, (s) => s.inHand);
      state.seats[cursor].hole.push(state.deck.pop());
    }
  }

  state.toAct = bb;
  settle(state);
  return state;
}

// ---------- legal moves ----------

export function getLegal(state, i) {
  const s = state.seats[i];
  const owed = Math.max(0, state.currentBet - s.bet);
  const maxTo = s.bet + s.stack;
  const othersCanRespond = state.seats.some((o) => o !== s && o.inHand && !o.folded && !o.allIn);
  // acted = this seat already acted since the last full raise, so a short all-in does not reopen raising.
  const canRaise = maxTo > state.currentBet && !s.acted && othersCanRespond;
  const minRaiseTo = canRaise ? Math.max(state.currentBet + state.lastRaiseSize, state.currentBet + 1) : null;
  const otherActionsRemain = state.seats.some((o) => o.seat !== i && needsAction(state, o.seat));
  const isLastToAct = !otherActionsRemain;
  const checkRunsOut = isLastToAct && actorsLeft(state).length <= 1;
  return {
    seat: i,
    stack: s.stack,
    bet: s.bet,
    pot: state.pot,
    currentBet: state.currentBet,
    toCall: owed,
    callAmount: Math.min(owed, s.stack),
    canFold: owed > 0,
    canCheck: owed === 0,
    canCall: owed > 0,
    canRaise,
    minRaiseTo: canRaise ? Math.min(minRaiseTo, maxTo) : null,
    maxRaiseTo: canRaise ? maxTo : null,
    allInTo: maxTo,
    isAllInCall: owed > 0 && owed >= s.stack,
    street: state.street,
    isLastToAct,
    checkRunsOut,
    checkEndsHand: isLastToAct && (state.street === 'river' || checkRunsOut),
  };
}

// ---------- applying a move ----------

const ALIASES = {
  bet: 'raise', raise_to: 'raise', raises: 'raise', bets: 'raise',
  shove: 'all_in', jam: 'all_in', allin: 'all_in', goes_all_in: 'all_in', all_in_raise: 'all_in',
  folds: 'fold', checks: 'check', calls: 'call',
};

export function act(state, i, decision) {
  if (state.phase !== 'betting') return { ok: false, error: 'The hand is not in a betting phase.' };
  if (state.toAct !== i) return { ok: false, error: 'It is not your turn.' };
  const s = state.seats[i];
  const legal = getLegal(state, i);
  const raw = String(decision?.action ?? '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  const action = ALIASES[raw] || raw;

  let norm = null;
  if (action === 'fold') {
    if (!legal.canFold) return { ok: false, error: 'You cannot fold when checking is free. Check or bet.' };
    if (legal.toCall > 0 && state.streetRaiseCount > 0) s.stats.folded_to_raise_count++;
    norm = { type: 'fold' };
  } else if (action === 'check') {
    if (!legal.canCheck) return { ok: false, error: `You cannot check: ${legal.toCall} chips are owed. Fold, call, or raise.` };
    norm = { type: 'check' };
  } else if (action === 'call') {
    norm = legal.canCall ? { type: 'call' } : { type: 'check' };
  } else if (action === 'all_in') {
    if (legal.canRaise) norm = { type: 'raise', to: legal.maxRaiseTo, allIn: true };
    else if (legal.canCall) norm = { type: 'call' };
    else norm = { type: 'check' };
  } else if (action === 'raise') {
    let to = Number(decision?.raise_to);
    if (decision?.raise_to === null || decision?.raise_to === undefined || decision?.raise_to === '' || !Number.isFinite(to)) {
      return { ok: false, error: 'A raise needs "raise_to": the total chips of your bet this round after raising.' };
    }
    to = Math.round(to);
    if (!legal.canRaise) {
      return { ok: false, error: `You cannot raise now. You can ${legal.canCall ? `call ${legal.callAmount}` : 'check'} or fold.` };
    }
    if (to <= legal.currentBet) return { ok: false, error: `raise_to must be more than the current bet of ${legal.currentBet}.` };
    if (to >= legal.maxRaiseTo) norm = { type: 'raise', to: legal.maxRaiseTo, allIn: true };
    else norm = { type: 'raise', to: Math.max(to, legal.minRaiseTo) };
  } else {
    return { ok: false, error: `Unknown action "${decision?.action}". Use fold, check, call, raise, or all_in.` };
  }

  if (state.street === 'preflop' && (norm.type === 'call' || norm.type === 'raise') && !s.vpipThisHand) {
    s.stats.vpip_count++;
    s.vpipThisHand = true;
  }
  if (state.street === 'preflop' && norm.type === 'raise') {
    if (!s.pfrThisHand) {
      s.stats.pfr_count++;
      s.pfrThisHand = true;
    }
    if (state.preflopRaiseCount === 1 && !s.threeBetThisHand) {
      s.stats.three_bet_count++;
      s.threeBetThisHand = true;
    }
    state.preflopRaiseCount++;
  }

  let text;
  if (norm.type === 'fold') {
    s.folded = true;
    s.acted = true;
    text = 'folds';
    s.lastAction = text;
    logLine(state, i, text);
  } else if (norm.type === 'check') {
    s.acted = true;
    text = 'checks';
    s.lastAction = text;
    logLine(state, i, text);
  } else if (norm.type === 'call') {
    const pay = Math.min(state.currentBet - s.bet, s.stack);
    s.stack -= pay;
    s.bet += pay;
    s.committed += pay;
    state.pot += pay;
    s.acted = true;
    if (s.stack === 0) s.allIn = true;
    text = s.allIn ? `calls ${pay} and is all in` : `calls ${pay}`;
    s.lastAction = text;
    logLine(state, i, text);
  } else {
    const to = norm.to;
    const pay = to - s.bet;
    const wasBet = state.currentBet === 0;
    if (!wasBet) state.streetRaiseCount++;
    const fullRaise = to - state.currentBet >= state.lastRaiseSize;
    s.stack -= pay;
    s.bet = to;
    s.committed += pay;
    state.pot += pay;
    if (s.stack === 0) s.allIn = true;
    if (fullRaise) {
      state.lastRaiseSize = to - state.currentBet;
      for (const o of state.seats) if (o !== s) o.acted = false;
    }
    s.acted = true;
    state.currentBet = to;
    text = s.allIn
      ? (wasBet ? `goes all in for ${to}` : `goes all in, raising to ${to}`)
      : (wasBet ? `bets ${to}` : `raises to ${to}`);
    s.lastAction = text;
    logLine(state, i, text);
  }

  state.toAct = i;
  settle(state);
  return { ok: true, applied: { type: norm.type, to: norm.to ?? null }, text };
}

// ---------- round / street / hand flow ----------

function settle(state) {
  const live = liveSeats(state);
  if (live.length === 1) {
    finishByFold(state, live[0]);
    return;
  }
  const next = nextActor(state, state.toAct);
  if (next !== null) {
    // One player left who can put chips in, with no bet to call: no one can answer a bet, so run it out.
    const actors = actorsLeft(state);
    if (actors.length <= 1 && actors.every((s) => s.bet === state.currentBet)) {
      runOutBoard(state);
      showdown(state);
      return;
    }
    state.toAct = next;
    return;
  }
  if (actorsLeft(state).length <= 1) {
    runOutBoard(state);
    showdown(state);
    return;
  }
  nextStreet(state);
}

function runOutBoard(state) {
  if (state.board.length === 0) {
    state.street = 'flop';
    state.board.push(state.deck.pop(), state.deck.pop(), state.deck.pop());
    logLine(state, null, `Flop: ${state.board.map(cardLabel).join(' ')}`);
  }
  if (state.board.length === 3) {
    state.street = 'turn';
    state.board.push(state.deck.pop());
    logLine(state, null, `Turn: ${cardLabel(state.board[3])}`);
  }
  if (state.board.length === 4) {
    state.street = 'river';
    state.board.push(state.deck.pop());
    logLine(state, null, `River: ${cardLabel(state.board[4])}`);
  }
}

function nextStreet(state) {
  const idx = STREETS.indexOf(state.street);
  if (idx === STREETS.length - 1) {
    showdown(state);
    return;
  }
  state.street = STREETS[idx + 1];
  state.streetRaiseCount = 0;
  const count = state.street === 'flop' ? 3 : 1;
  const dealt = [];
  for (let k = 0; k < count; k++) {
    const c = state.deck.pop();
    state.board.push(c);
    dealt.push(c);
  }
  for (const s of state.seats) {
    s.bet = 0;
    s.acted = false;
  }
  state.currentBet = 0;
  state.lastRaiseSize = state.blindAmounts.bigBlind;
  logLine(state, null, `${STREET_LABELS[state.street]}: ${dealt.map(cardLabel).join(' ')} — pot ${state.pot}`);
  const next = nextActor(state, state.button);
  if (next === null) {
    runOutBoard(state);
    showdown(state);
    return;
  }
  state.toAct = next;
}

// ---------- ending a hand ----------

function orderAfterButton(state, seats) {
  const n = state.seats.length;
  return [...seats].sort((a, b) => ((a.seat - state.button - 1 + n) % n) - ((b.seat - state.button - 1 + n) % n));
}

function finishByFold(state, winner) {
  const amount = state.pot;
  winner.stack += amount;
  winner.won += amount;
  state.pot = 0;
  state.handResult = {
    handNumber: state.handNumber,
    reason: 'fold',
    board: [...state.board],
    wentToShowdown: false,
    reveals: [],
    pots: [{ amount, winners: [winner.seat], handName: null }],
    winners: [winner.seat],
    text: `${winner.name} wins ${amount} — everyone else folded`,
  };
  logLine(state, null, state.handResult.text);
  finishHand(state);
}

function showdown(state) {
  const live = liveSeats(state);
  for (const s of live) {
    s.revealed = true;
    const ev = evaluate([...s.hole, ...state.board]);
    s.handName = ev.name;
    s.score = ev.score;
  }

  // Uncalled chips go back before pots are built.
  const maxC = Math.max(...state.seats.map((s) => s.committed));
  const tops = state.seats.filter((s) => s.committed === maxC);
  if (tops.length === 1 && maxC > 0) {
    const second = Math.max(0, ...state.seats.filter((s) => s !== tops[0]).map((s) => s.committed));
    const uncalled = maxC - second;
    if (uncalled > 0) {
      tops[0].committed -= uncalled;
      tops[0].stack += uncalled;
      state.pot -= uncalled;
      logLine(state, null, `${uncalled} uncalled chips return to ${tops[0].name}`);
    }
  }

  const levels = [...new Set(state.seats.map((s) => s.committed).filter((c) => c > 0))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    const contributors = state.seats.filter((s) => s.committed >= level);
    const amount = (level - prev) * contributors.length;
    prev = level;
    const eligible = contributors.filter((s) => s.inHand && !s.folded);
    if (amount <= 0 || eligible.length === 0) continue;
    const best = Math.max(...eligible.map((s) => s.score));
    const winners = orderAfterButton(state, eligible.filter((s) => s.score === best));
    const share = Math.floor(amount / winners.length);
    let rem = amount % winners.length;
    const paid = [];
    for (const w of winners) {
      const give = share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      w.stack += give;
      w.won += give;
      paid.push(w.seat);
    }
    pots.push({ amount, winners: paid, handName: winners[0].handName });
  }

  for (const i of new Set(pots.flatMap((p) => p.winners))) state.seats[i].stats.showdowns_won++;

  const potTexts = pots.map((p) => {
    const names = p.winners.map((i) => state.seats[i].name).join(' & ');
    return `${names} ${p.winners.length > 1 ? 'split' : 'wins'} ${p.amount} with ${p.handName}`;
  });
  state.pot = 0;
  state.handResult = {
    handNumber: state.handNumber,
    reason: 'showdown',
    board: [...state.board],
    wentToShowdown: true,
    reveals: live.map((s) => ({ seat: s.seat, hole: [...s.hole], handName: s.handName })),
    pots,
    winners: [...new Set(pots.flatMap((p) => p.winners))],
    text: potTexts.join('; '),
  };
  logLine(state, null, state.handResult.text);
  finishHand(state);
}

// Text summary of the finished hand as one seat saw it: own cards, board, all
// actions, and only the cards that were shown at showdown.
function describeFinishedHand(state, idx) {
  const s = state.seats[idx];
  const res = state.handResult;
  const out = [];
  out.push(`Hand ${state.handNumber}: you (${s.name}) held ${s.hole.map(cardLabel).join(' ')}. You now have ${s.stack} chips.`);
  out.push(`Board: ${res.board.length ? res.board.map(cardLabel).join(' ') : '(no board — the hand ended before the flop)'}`);
  out.push(`Actions: ${state.handLog.filter((e) => e.seat !== null).map((e) => `${state.seats[e.seat].name} ${e.text}`).join('; ')}`);
  if (res.wentToShowdown) {
    out.push(`Showdown: ${res.reveals.map((r) => `${r.seat === idx ? 'you' : state.seats[r.seat].name}: ${r.hole.map(cardLabel).join(' ')} (${r.handName})`).join('; ')}`);
  } else {
    out.push('Showdown: no cards were shown (everyone else folded).');
  }
  out.push(`Result: ${res.text}`);
  return out.join('\n');
}

function finishHand(state) {
  state.phase = 'handover';
  state.toAct = null;
  for (const s of state.seats) s.bet = 0;

  const perSeat = state.seats.map((_, idx) => describeFinishedHand(state, idx));
  state.finishedHands.push({
    handNumber: state.handNumber,
    result: state.handResult,
    perSeat,
    lines: state.handLog.map((e) => e.text),
  });

  const remaining = state.seats.filter((s) => s.stack > 0);
  if (state.handNumber >= state.rules.maxHands || remaining.length <= 1) {
    state.phase = 'matchover';
    const best = Math.max(...state.seats.map((s) => s.stack));
    const champs = state.seats.filter((s) => s.stack === best);
    state.matchResult = {
      handNumber: state.handNumber,
      champions: champs.map((s) => s.seat),
      bestStack: best,
      text: champs.length === 1
        ? `${champs[0].name} wins the match with ${best} chips`
        : `Match tie: ${champs.map((s) => s.name).join(' and ')} with ${best} chips each`,
    };
    logLine(state, null, state.matchResult.text);
  }
}
