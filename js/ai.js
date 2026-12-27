// js/ai.js — prompts, Ollama chat calls, reply parsing, memory notes, and demo players.

import { evaluate, cardLabel, rankOf, suitOf, freshDeck, RANK_CHARS } from './poker.js';
import { getLegal, STREET_LABELS, STREETS } from './engine.js';

export const DEFAULT_BASE_URL = 'http://localhost:11434';
export const SERVER_CANDIDATES = [
  { provider: 'ollama', baseUrl: 'http://localhost:11434' },
  { provider: 'ollama', baseUrl: 'http://127.0.0.1:8790' },
  { provider: 'openai', baseUrl: 'http://127.0.0.1:8000/v1' },
];
const DECISION_TIMEOUT_MS = 240000;
const MEMORY_TIMEOUT_MS = 120000;

export const isThinkingModel = (model) => /qwen3|qwq/i.test(String(model || ''));

const trimUrl = (u) => String(u || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');

function localApi(path) {
  return `${location.origin}/_local/${path}`;
}

function abortError() {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

const DECISION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    thought: { type: 'string' },
    action: { type: 'string' },
  },
  required: ['thought', 'action'],
};

// ---------- Ollama ----------

export async function listModels(baseUrl = DEFAULT_BASE_URL, signal) {
  const result = await discoverModels(signal);
  return result.models.filter((m) => m.baseUrl === trimUrl(baseUrl)).map((m) => m.name);
}

export async function discoverModels(signal) {
  const res = await fetch(localApi('discover'), { signal });
  if (!res.ok) throw new Error(`Local model discovery failed (${res.status}).`);
  return res.json();
}

async function chatStream({ provider = 'ollama', baseUrl, body, signal, timeoutMs, onDelta }) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetch(localApi('chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, baseUrl: trimUrl(baseUrl), body }),
      signal: combined,
    });
  } catch (e) {
    if (e.name === 'TimeoutError') throw e;
    if (e.name === 'AbortError' || signal?.aborted) throw abortError();
    throw new Error(`Could not contact local model bridge for ${trimUrl(baseUrl)}.`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`${provider === 'ollama' ? 'Ollama' : 'OpenAI-style server'} error ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let thinking = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.error) throw new Error(String(obj.error));
        const msg = obj.message || {};
        if (msg.thinking) {
          thinking += msg.thinking;
          onDelta?.({ thinking: msg.thinking });
        }
        if (msg.content) {
          content += msg.content;
          onDelta?.({ content: msg.content });
        }
      }
    }
  } catch (e) {
    if (e.name === 'TimeoutError') throw e;
    if (e.name === 'AbortError' || signal?.aborted) throw abortError();
    throw e;
  }
  return { content, thinking };
}

// Drops "think" or "format" when Ollama rejects them (older versions, models without thinking).
async function chatWithFallback({ provider = 'ollama', baseUrl, body, signal, onDelta, timeoutMs }) {
  let b = { ...body, stream: true };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await chatStream({ provider, baseUrl, body: b, signal, timeoutMs, onDelta });
    } catch (e) {
      if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
      const msg = String(e.message || '').toLowerCase();
      if ((e.status === 400 || e.status === 500) && 'think' in b && msg.includes('think')) {
        b = { ...b };
        delete b.think;
        continue;
      }
      if ((e.status === 400 || e.status === 500) && b.format && msg.includes('format')) {
        b = { ...b };
        delete b.format;
        continue;
      }
      throw e;
    }
  }
  throw new Error('Ollama rejected the request');
}

// ---------- prompt building ----------

const STAT_KEYS = ['hands_played', 'vpip_count', 'pfr_count', 'three_bet_count', 'folded_to_raise_count', 'showdowns_won'];
const safeStats = (seat) => Object.fromEntries(STAT_KEYS.map((key) => [key, Number(seat.stats?.[key] || 0)]));

function premiumHole(hole) {
  if (hole.length !== 2) return false;
  const ranks = hole.map(rankOf).sort((a, b) => b - a);
  const pair = ranks[0] === ranks[1] && [9, 10, 11, 12].includes(ranks[0]); // JJ+
  const aceKing = ranks[0] === 12 && ranks[1] === 11;
  return pair || aceKing;
}

function isWeakAceOffsuit(hole) {
  if (!hole || hole.length !== 2) return false;
  const ranks = hole.map(rankOf).sort((a, b) => b - a);
  return ranks[0] === 12 && ranks[1] <= 7 && suitOf(hole[0]) !== suitOf(hole[1]);
}

function holeHandCode(hole) {
  if (!hole || hole.length !== 2) return '';
  const r0 = rankOf(hole[0]);
  const r1 = rankOf(hole[1]);
  const hi = Math.max(r0, r1);
  const lo = Math.min(r0, r1);
  const c0 = RANK_CHARS[hi] === '10' ? 'T' : RANK_CHARS[hi];
  const c1 = RANK_CHARS[lo] === '10' ? 'T' : RANK_CHARS[lo];
  if (hi === lo) return `${c0}${c1}`;
  return `${c0}${c1}${suitOf(hole[0]) === suitOf(hole[1]) ? 's' : 'o'}`;
}

function addSizeAction(actions, key, amount, maxTarget, minTarget, mode) {
  const target = Math.min(maxTarget, Math.floor(amount));
  if (target < minTarget) return;
  const entry = { key, amount: target, mode };
  if (target >= maxTarget) entry.all_in = true;
  actions.push(entry);
}

export function buildLegalActions(state, seatIndex) {
  const seat = state.seats[seatIndex];
  const legal = getLegal(state, seatIndex);
  const bigBlind = state.blindAmounts?.bigBlind || state.rules.bigBlind;
  const stackInBb = seat.stack / bigBlind;
  const strongHole = premiumHole(seat.hole);
  const allowAllIn = stackInBb <= 15 || strongHole;
  const actions = [];
  if (legal.toCall > 0) actions.push({ key: 'fold', amount: 0, mode: 'fold' });
  else actions.push({ key: 'check', amount: 0, mode: 'check' });
  if (legal.toCall > 0 && legal.canCall) {
    const callEntry = { key: 'call', amount: legal.toCall, pay_amount: legal.callAmount, mode: 'call' };
    if (legal.isAllInCall) callEntry.all_in = true;
    actions.push(callEntry);
  }

  if (legal.canRaise) {
    const preflop = state.street === 'preflop';
    const maxTarget = legal.maxRaiseTo;
    const riskCap = stackInBb > 15
      ? preflop
        ? 4 * Math.max(legal.currentBet, bigBlind)
        : legal.currentBet + state.pot * 1.5
      : maxTarget;
    const cappedMax = Math.min(maxTarget, Math.floor(riskCap));
    if (stackInBb <= 1) {
      actions.push({ key: 'all_in', amount: maxTarget, mode: 'all_in', all_in: true });
    } else if (preflop) {
      const base = Math.max(legal.currentBet, bigBlind);
      addSizeAction(actions, 'raise_3x', 3 * base, cappedMax, legal.minRaiseTo, 'raise');
      const potTarget = legal.currentBet + state.pot + legal.callAmount;
      addSizeAction(actions, 'raise_pot', potTarget, cappedMax, legal.minRaiseTo, 'raise');
    } else if (legal.toCall === 0) {
      addSizeAction(actions, 'bet_half_pot', Math.max(legal.minRaiseTo, Math.ceil(state.pot / 2)), cappedMax, legal.minRaiseTo, 'raise');
      addSizeAction(actions, 'bet_pot', Math.max(legal.minRaiseTo, state.pot), cappedMax, legal.minRaiseTo, 'raise');
    } else {
      addSizeAction(actions, 'raise_min', legal.minRaiseTo, cappedMax, legal.minRaiseTo, 'raise');
      const potRaise = legal.currentBet + state.pot + legal.callAmount;
      addSizeAction(actions, 'bet_pot', potRaise, cappedMax, legal.minRaiseTo, 'raise');
    }
    if (allowAllIn && !actions.some((a) => a.key === 'all_in')) actions.push({ key: 'all_in', amount: maxTarget, mode: 'all_in', all_in: true });
  }
  return actions;
}

export function buildDecisionState(state, seatIndex, legalActions = buildLegalActions(state, seatIndex)) {
  const seat = state.seats[seatIndex];
  const liveOpponents = state.seats.filter((s) => s.seat !== seatIndex && s.inHand && !s.folded);
  const otherSeats = state.seats.filter((s) => s.seat !== seatIndex);
  const headsUpVsSmallBlind = liveOpponents.length === 1
    && state.blinds?.bb === seatIndex
    && state.seats[state.blinds.sb]?.inHand
    && !state.seats[state.blinds.sb]?.folded;
  const position = state.button === seatIndex ? 'BTN' : state.blinds?.sb === seatIndex ? 'SB' : 'BB';
  const bigBlind = state.blindAmounts?.bigBlind || state.rules.bigBlind;
  const legal = getLegal(state, seatIndex);
  const callAmount = legal.callAmount;
  const targetCommitted = seat.committed + callAmount;
  const maxWinnablePot = callAmount > 0
    ? state.seats.reduce((sum, s) => sum + Math.min(s.committed, targetCommitted), callAmount)
    : state.pot;
  const potOdds = callAmount > 0 && maxWinnablePot > 0 ? callAmount / maxWinnablePot * 100 : 0;
  const facts = computeHandFacts(state, seatIndex);
  const opponentStats = Object.fromEntries(otherSeats.map((s) => [s.name, safeStats(s)]));
  const streetHistory = summarizeStreetHistory(state).split('\n').filter(Boolean);
  return {
    hand_number: state.handNumber,
    total_hands: state.rules.maxHands,
    street: STREET_LABELS[state.street],
    position,
    active_opponents_count: liveOpponents.length,
    acts_first_postflop: headsUpVsSmallBlind && state.street !== 'preflop',
    is_last_to_act: legal.isLastToAct,
    check_closes_street: legal.canCheck && legal.isLastToAct && !legal.checkEndsHand,
    check_ends_hand: legal.canCheck && legal.checkEndsHand,
    hole_cards: seat.hole.map(cardLabel),
    hole_hand_type: holeHandCode(seat.hole),
    board_cards: state.street === 'preflop' ? [] : state.board.map(cardLabel),
    street_history: streetHistory,
    pot_size: state.pot,
    current_bet: state.currentBet,
    to_call: legal.toCall,
    pay_amount: callAmount,
    is_all_in_call: legal.isAllInCall,
    pot_odds_pct: Math.round(potOdds * 10) / 10,
    pot_odds_meaning: callAmount > 0 ? 'break-even equity needed to call; lower % means a cheaper call' : 'free check (0% needed)',
    stack: seat.stack,
    stack_in_bb: Math.round((seat.stack / bigBlind) * 10) / 10,
    legal_actions: legalActions,
    opponent_stats: opponentStats,
    engine_hand_facts: {
      made_hand: facts.madeHand,
      board_pairs: facts.boardPairs,
      shared_board_hand: facts.sharedBoardHand || 'none',
      shared_trips: facts.sharedTrips || 'none',
      cards_remaining: facts.remainingToDeal,
      draws: facts.draws,
    },
  };
}

function isOversizedAction(option, state, seatIndex) {
  if (!option || option.key === 'all_in') return false;
  const seat = state.seats[seatIndex];
  const bigBlind = state.blindAmounts?.bigBlind || state.rules.bigBlind;
  if (seat.stack / bigBlind <= 15) return false;
  if (state.street === 'preflop') return option.amount > 4 * Math.max(state.currentBet, bigBlind);
  return option.mode === 'raise' && option.amount - state.currentBet > state.pot * 1.5;
}

export function validateDecisionReply(content, legalActions, state, seatIndex) {
  let value;
  try { value = JSON.parse(String(content || '').trim()); }
  catch { return { ok: false, error: 'reply must be one JSON object' }; }
  if (!value || Array.isArray(value) || typeof value !== 'object' || typeof value.thought !== 'string' || typeof value.action !== 'string' || Object.keys(value).some((key) => !['thought', 'action'].includes(key))) {
    return { ok: false, error: 'reply must contain only string fields thought and action' };
  }
  const option = legalActions.find((item) => item.key === value.action);
  if (!option) return { ok: false, error: `action must be one of: ${legalActions.map((item) => item.key).join(', ')}` };
  if (isOversizedAction(option, state, seatIndex)) return { ok: false, error: `${value.action} exceeds the safe size limit` };
  return { ok: true, value: { thought: value.thought.trim(), action: value.action, option } };
}

export function fallbackAction(legalActions, potOddsPct) {
  if (legalActions.some((item) => item.key === 'check')) return 'check';
  if (potOddsPct <= 25 && legalActions.some((item) => item.key === 'call')) return 'call';
  if (legalActions.some((item) => item.key === 'fold')) return 'fold';
  return legalActions[0]?.key || 'check';
}

export async function decideWithRetry({ ask, legalActions, state, seatIndex, potOddsPct }) {
  let first = null;
  let lastError = 'no response';
  try {
    first = await ask();
    const firstCheck = validateDecisionReply(first.content, legalActions, state, seatIndex);
    if (firstCheck.ok) return { ...firstCheck.value, thinking: first.thinking || '', raw: first.content, attempts: 1, failed: false };
    lastError = firstCheck.error;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    lastError = error.message || String(error);
  }
  const allowed = legalActions.map((item) => item.key).join(', ');
  let second = null;
  try {
    second = await ask(`Your previous reply was invalid: ${lastError}. Reply once with exactly {"thought":"one short reason","action":"KEY"}. Allowed keys: ${allowed}. Do not include a size.`);
    const checked = validateDecisionReply(second.content, legalActions, state, seatIndex);
    if (checked.ok) return { ...checked.value, thinking: `${first?.thinking || ''}${second.thinking || ''}`, raw: second.content, attempts: 2, failed: false };
    lastError = checked.error;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    lastError = error.message || String(error);
  }
  const action = fallbackAction(legalActions, potOddsPct);
  return { action, thought: `(Automatic ${action}: the model did not return a valid legal action. ${lastError})`, thinking: `${first?.thinking || ''}${second?.thinking || ''}`, raw: second?.content || first?.content || '', attempts: 2, failed: false, fallback: true };
}

export function describeLegal(legal) {
  const toCall = Number(legal.toCall ?? legal.callAmount ?? 0);
  const lines = [];
  if (toCall === 0) {
    if (legal.canCheck) {
      let outcome = 'passes action to the next player';
      if (legal.isLastToAct && legal.checkEndsHand) outcome = 'ends the hand immediately and goes to showdown; no later betting action';
      else if (legal.isLastToAct) outcome = 'closes this betting street; the next community card is dealt';
      lines.push(`- CHECK: pay 0; ${outcome}`);
    }
    if (legal.canRaise) lines.push(`- BET: choose a total street bet from ${legal.minRaiseTo} to ${legal.maxRaiseTo} chips (send action "bet" and raise_to as that total)`);
  } else {
    if (legal.canFold) lines.push('- FOLD: give up this hand and pay no more');
    if (legal.canCall) lines.push(legal.isAllInCall
      ? `- CALL ${legal.callAmount}: put in your last ${legal.callAmount} chips and go all in`
      : `- CALL ${legal.callAmount}: match the current bet`);
    if (legal.canRaise) lines.push(`- RAISE: choose a total street bet from ${legal.minRaiseTo} to ${legal.maxRaiseTo} chips (send action "raise" and raise_to as that total)`);
  }
  if (!lines.length) lines.push('- No betting action is available; this hand is resolving.');
  return lines.join('\n');
}

const pluralRank = (rank, count) => `${RANK_CHARS[rank]}${count === 1 ? '' : 's'} ×${count}`;

export function summarizeStreetHistory(state) {
  const currentIndex = Math.max(0, STREETS.indexOf(state.street));
  const streets = STREETS.slice(0, currentIndex + 1);
  return streets.map((street, index) => {
    const title = STREET_LABELS[street];
    const deal = state.handLog.find((e) => e.street === street && e.seat === null && e.text.startsWith(`${title}:`));
    const boardPart = deal ? ` ${deal.text.slice(title.length + 1).split(' — ')[0].trim()}` : '';
    const actions = state.handLog.filter((e) => e.street === street && e.seat !== null && !/posts the (small|big) blind/.test(e.text)).map((e) => `${state.seats[e.seat].name} ${e.text}`);
    const nextStreet = streets[index + 1];
    const nextDeal = nextStreet && state.handLog.find((e) => e.street === nextStreet && e.seat === null && e.text.startsWith(`${STREET_LABELS[nextStreet]}:`));
    const pot = nextDeal ? nextDeal.pot : state.pot;
    return `${title}${boardPart}: ${actions.length ? actions.join('; ') : 'no actions'} (pot ${pot})`;
  }).join('\n');
}

export function computeHandFacts(state, seatIndex) {
  const seat = state.seats[seatIndex];
  const known = [...seat.hole, ...state.board];
  const remainingToDeal = Math.max(0, 5 - state.board.length);
  let evaluation = null;
  let madeHand = 'Not available until the flop';
  if (known.length >= 5) {
    evaluation = evaluate(known);
    const counts = new Map();
    for (const card of evaluation.best5) counts.set(rankOf(card), (counts.get(rankOf(card)) || 0) + 1);
    const bestFive = [...evaluation.best5].sort((a, b) => (counts.get(rankOf(b)) - counts.get(rankOf(a))) || (rankOf(b) - rankOf(a)));
    madeHand = `${evaluation.name}; best five: ${bestFive.map(cardLabel).join(' ')}`;
  }

  const byRank = new Map();
  for (const card of state.board) byRank.set(rankOf(card), (byRank.get(rankOf(card)) || 0) + 1);
  const pairedRanks = [...byRank.entries()].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const boardPairs = pairedRanks.length
    ? pairedRanks.map(([rank, count]) => pluralRank(rank, count)).join(', ')
    : 'none';
  const sharedTrips = pairedRanks.filter(([, count]) => count >= 3).map(([rank, count]) => `every player shares at least ${pluralRank(rank, count)}`).join('; ');
  const sharedBoardHand = pairedRanks.length
    ? pairedRanks.map(([rank, count]) => count >= 3
      ? `every player shares at least ${pluralRank(rank, count)}`
      : `every player shares the board pair of ${pluralRank(rank, count)} (you only beat others with a higher hand or better kicker)`).join('; ')
    : '';

  let flushOuts = 0;
  let straightOuts = 0;
  if (state.street === 'flop' || state.street === 'turn') {
    const suits = new Map();
    for (const card of known) suits.set(suitOf(card), (suits.get(suitOf(card)) || 0) + 1);
    if (!(evaluation && evaluation.cat >= 5)) {
      for (const [suit, count] of suits) if (count === 4) flushOuts = Math.max(flushOuts, 13 - count);
    }
    if (!(evaluation && (evaluation.cat === 4 || evaluation.cat === 8))) {
      for (const card of freshDeck()) {
        if (known.includes(card)) continue;
        const result = evaluate([...known, card]);
        if (result.cat === 4 || result.cat === 8) straightOuts++;
      }
    }
  }
  const draws = remainingToDeal === 0
    ? 'none; river is final and no cards remain to be dealt'
    : state.street === 'preflop'
      ? 'not counted before the flop'
      : `flush outs on next card: ${flushOuts}; straight outs on next card: ${straightOuts}`;
  return {
    madeHand,
    boardPairs,
    sharedBoardHand,
    sharedTrips,
    remainingToDeal,
    draws,
    board: state.board.map(cardLabel).join(' ') || '(none)',
  };
}

export function buildDecisionMessages({ state, seat: idx, legalActions = buildLegalActions(state, idx) }) {
  const seat = state.seats[idx];
  const stateBlock = buildDecisionState(state, idx, legalActions);
  const system = [
    'You are a Texas Hold’em player. Choose one action using only the provided STATE object and numeric opponent_stats.',
    'Do not invent cards, betting history, streets, draws, or facts. Use hole_cards, hole_hand_type, street_history, and engine_hand_facts exactly as given.',
    'pot_odds_pct is the minimum equity % needed to break even on a call (lower % = cheaper price; 0% = free check). Amounts are in chips, not big blinds.',
    'When shared_board_hand is not "none", every player shares those board cards; do not treat a bare board pair as a strong unique hand.',
    'When check_ends_hand is true, checking ends the hand immediately at showdown. When check_closes_street is true, checking deals the next street. On the River (cards_remaining: 0), no more cards are dealt — never talk about seeing the next card.',
    'Heads-up post-flop, the big blind acts first against the small blind. Use acts_first_postflop and position exactly as provided.',
  ];
  if (stateBlock.stack_in_bb >= 50 && isWeakAceOffsuit(seat.hole)) {
    system.push('Your hand is a weak offsuit ace (A2o-A9o) at 50+ big blinds: prefer calling or small pots over big raises or shoves.');
  }
  system.push(
    'Use only a key listed in legal_actions. Never add a chip amount or extra JSON fields.',
    'Return one JSON object with string fields thought and action only, matching the schema: {"thought":"<one short grounded reason>","action":"<KEY from legal_actions>"}. No markdown.',
  );
  return [
    { role: 'system', content: system.join('\n') },
    { role: 'user', content: `STATE (authoritative key-value data):\n${JSON.stringify(stateBlock, null, 2)}` },
  ];
}

// ---------- reply parsing ----------

export function parseDecision(content) {
  let text = String(content ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();

  let obj = null;
  try {
    obj = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        obj = JSON.parse(m[0]);
      } catch {
        obj = null;
      }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'the reply was not a JSON object' };

  const rawAction = String(obj.action ?? '').toLowerCase().trim().replace(/[\s-]+/g, '_').replace(/[^a-z_]/g, '');
  const aliases = {
    fold: 'fold', folds: 'fold', check: 'check', checks: 'check', call: 'call', calls: 'call',
    raise: 'raise', raises: 'raise', bet: 'raise', raise_to: 'raise', all_in: 'all_in', allin: 'all_in',
    shove: 'all_in', jam: 'all_in', goes_all_in: 'all_in',
  };
  const action = aliases[rawAction] || rawAction;
  if (!['fold', 'check', 'call', 'raise', 'all_in'].includes(action)) {
    return { ok: false, error: `unknown action "${obj.action}"` };
  }

  let raiseTo = obj.raise_to ?? obj.raiseTo ?? obj.amount ?? obj.to ?? null;
  if (raiseTo !== null && raiseTo !== undefined && raiseTo !== '') {
    const n = Number(String(raiseTo).replace(/[^0-9.]/g, ''));
    raiseTo = Number.isFinite(n) ? Math.round(n) : null;
  } else {
    raiseTo = null;
  }

  const thought = String(obj.thought ?? obj.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 600) || '(no explanation given)';
  return { ok: true, value: { thought, action, raise_to: raiseTo } };
}

// ---------- one decision ----------

export async function decide({
  provider = 'ollama',
  baseUrl = DEFAULT_BASE_URL,
  model,
  state,
  seat: seatIndex,
  legalActions = buildLegalActions(state, seatIndex),
  think = false,
  signal,
  onDelta,
}) {
  const stateBlock = buildDecisionState(state, seatIndex, legalActions);
  const baseMessages = buildDecisionMessages({ state, seat: seatIndex, legalActions });
  const ask = async (correction = '') => {
    const messages = correction ? [...baseMessages, { role: 'user', content: correction }] : baseMessages;
    return chatWithFallback({
      provider,
      baseUrl,
      body: { model, messages, think, format: { ...DECISION_SCHEMA, properties: { ...DECISION_SCHEMA.properties, action: { type: 'string', enum: legalActions.map((item) => item.key) } } }, options: { temperature: 0.8, top_p: 0.95 } },
      signal,
      onDelta,
      timeoutMs: DECISION_TIMEOUT_MS,
    });
  };
  return decideWithRetry({ ask, legalActions, state, seatIndex, potOddsPct: stateBlock.pot_odds_pct });
}

// ---------- memory notes ----------

export function validateMemoryOutput(content, playerNames, streetsReached) {
  let parsed;
  try { parsed = JSON.parse(String(content || '').trim()); }
  catch { return { ok: false, error: 'memory reply must be one JSON object', notes: {}, rejected: [...playerNames] }; }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || Object.keys(parsed).length !== playerNames.length || playerNames.some((name) => typeof parsed[name] !== 'string')) {
    return { ok: false, error: 'memory reply must contain one string for each player', notes: {}, rejected: [...playerNames] };
  }
  const reached = new Set(streetsReached.map((street) => street.toLowerCase()));
  const notes = {};
  const rejected = [];
  for (const name of playerNames) {
    const note = parsed[name].trim();
    const words = note.split(/\s+/).filter(Boolean);
    const sentenceMarks = note.match(/[.!?](?=\s|$)/g) || [];
    const noteWithoutPreflop = note.replace(/\bpre-flop\b/ig, '');
    const unplayedStreet = ['flop', 'turn', 'river', 'showdown'].some((street) => new RegExp(`\\b${street}\\b`, 'i').test(noteWithoutPreflop) && !reached.has(street));
    if (!note || words.length > 25 || sentenceMarks.length > 1 || unplayedStreet) rejected.push(name);
    else notes[name] = note;
  }
  return { ok: rejected.length === 0, notes, rejected, error: rejected.length ? 'one or more notes were too long, multi-sentence, or mentioned an unplayed street' : '' };
}

export function buildMemoryMessages({ actionLogLines, streetsReached, shownCards, counters }) {
  const names = Object.keys(counters);
  const system = [
    'Write exactly one short factual note string per player, no more than 25 words and at most one sentence each.',
    'Use only observed actions from action_log_lines and numeric values in counters. Never invent cards, streets, hands, motives, or outcomes.',
    'Return one strict JSON object with exactly these player names as keys and one string as each value. No markdown or other fields.',
    `Required player keys: ${names.join(', ')}`,
  ].join('\n');
  const user = JSON.stringify({ action_log_lines: [...actionLogLines], streets_reached: [...streetsReached], shown_cards: shownCards, counters });
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

export async function updateMemory({ provider = 'ollama', baseUrl = DEFAULT_BASE_URL, model, actionLogLines, streetsReached, shownCards, counters, signal }) {
  const playerNames = Object.keys(counters);
  const messages = buildMemoryMessages({ actionLogLines, streetsReached, shownCards, counters });
  const schema = { type: 'object', additionalProperties: false, properties: Object.fromEntries(playerNames.map((name) => [name, { type: 'string' }])), required: playerNames };
  const timeout = AbortSignal.timeout(MEMORY_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetch(localApi('chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, baseUrl: trimUrl(baseUrl), body: { model, messages, stream: false, think: false, format: schema, options: { temperature: 0.3 } } }),
      signal: combined,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(`Could not contact local model bridge for ${trimUrl(baseUrl)}.`);
  }
  if (!res.ok) throw new Error(`Model server error ${res.status} while updating memory`);
  const data = await res.json();
  const text = String(data?.message?.content || '').trim();
  if (!text) return { ok: false, error: 'empty memory answer', notes: {}, rejected: playerNames };
  return validateMemoryOutput(text, playerNames, streetsReached);
}

// ---------- demo players (no Ollama) ----------

export async function demoDecide({ state, seat: idx, legal, onDelta, signal }) {
  const s = state.seats[idx];
  const cards = [...s.hole, ...state.board];
  let strength;
  let read;
  if (cards.length >= 5) {
    const ev = evaluate(cards);
    strength = Math.min(1, 0.14 + ev.cat * 0.13 + (ev.cat === 0 ? Math.max(0, ev.kickers[0] - 6) * 0.012 : 0));
    read = `I have ${ev.name.toLowerCase()}, which is ${strength > 0.6 ? 'strong' : strength > 0.35 ? 'decent' : 'weak'}`;
  } else {
    const [a, b] = s.hole;
    const hi = Math.max(rankOf(a), rankOf(b));
    const lo = Math.min(rankOf(a), rankOf(b));
    strength = hi === lo ? 0.72 : 0.22 + ((hi + lo) / 24) * 0.45;
    read = hi === lo ? 'I have a pocket pair' : hi >= 10 ? 'I have two big cards' : 'my hole cards are average';
  }
  strength = Math.max(0, Math.min(1, strength + (Math.random() - 0.5) * 0.12));
  const rnd = Math.random();
  const potOdds = legal.toCall / Math.max(1, state.pot + legal.toCall);
  const sizing = () => {
    const bigBlind = state.blindAmounts?.bigBlind || state.rules.bigBlind;
    const to = Math.round((state.currentBet + Math.max(state.pot + legal.toCall, bigBlind * 2)) / 10) * 10;
    return Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, to));
  };

  let action;
  let raiseTo = 0;
  if (legal.canCheck) {
    if (legal.canRaise && strength > 0.86 && rnd < 0.45) action = 'all_in';
    else if (legal.canRaise && strength > 0.55 && rnd < 0.6) {
      action = 'raise';
      raiseTo = sizing();
    } else action = 'check';
  } else if (strength > 0.8) {
    if (legal.canRaise && rnd < 0.35) action = 'all_in';
    else if (legal.canRaise && rnd < 0.75) {
      action = 'raise';
      raiseTo = sizing();
    } else action = 'call';
  } else if (strength > 0.55) {
    if (legal.canRaise && rnd < 0.35) {
      action = 'raise';
      raiseTo = sizing();
    } else action = rnd < 0.9 ? 'call' : 'fold';
  } else if (strength > 0.35 || potOdds < 0.12) {
    action = rnd < 0.6 ? 'call' : 'fold';
  } else {
    action = rnd < 0.75 ? 'fold' : 'call';
  }
  if ((action === 'all_in' || action === 'raise') && !legal.canRaise) action = legal.canCall ? 'call' : 'check';

  const plan = action === 'raise' ? `raise to ${raiseTo}` : action === 'all_in' ? 'go all in' : action;
  const script = `The pot is ${state.pot} and it costs ${legal.callAmount} to call. ${read}. I will ${plan}.`;
  for (const chunk of script.split(/(?<=[.,]) /)) {
    if (signal?.aborted) throw abortError();
    onDelta?.({ thinking: chunk + ' ' });
    await new Promise((r) => setTimeout(r, 45 + Math.random() * 45));
  }
  return { thought: `I will ${plan}: ${read}.`, action, raise_to: raiseTo, thinking: script, failed: false };
}
