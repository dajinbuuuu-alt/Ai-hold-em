// js/ai.js — prompts, Ollama chat calls, reply parsing, memory notes, and demo players.

import { evaluate, cardLabel, rankOf, suitOf, freshDeck, RANK_CHARS } from './poker.js';
import { STREET_LABELS, STREETS } from './engine.js';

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
  properties: {
    thought: { type: 'string' },
    action: { type: 'string', enum: ['fold', 'check', 'call', 'bet', 'raise', 'all_in'] },
    raise_to: { type: 'integer' },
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
    sharedTrips,
    remainingToDeal,
    draws,
    board: state.board.map(cardLabel).join(' ') || '(none)',
  };
}

export function buildDecisionMessages({ state, seat: idx, legal, memory = '', recentHands = [] }) {
  const seat = state.seats[idx];
  const r = state.rules;
  const { sb, bb } = state.blinds || {};

  const system = [
    `You are ${seat.name}, one of three AI poker players in a No-Limit Texas Hold'em match. You are competitive and you want to win every chip at the table.`,
    "You only see your own two hole cards and the shared community cards. You never see an opponent's hole cards unless they are shown at showdown.",
    '',
    'Your private notes from earlier hands (about yourself and your opponents):',
    (memory && memory.trim()) || '(empty — you have no notes yet)',
    'Older memory notes are hypotheses. They never override the exact engine hand facts and legal actions in the current prompt.',
  ];
  if (recentHands.length) {
    system.push('', 'How the last hands of this match went for you:');
    for (const h of recentHands) system.push(h, '');
  }
  system.push(
    '',
    'Answer with ONLY one JSON object in this exact shape:',
    '{"thought": "your reasoning here", "action": "fold | check | call | bet | raise | all_in", "raise_to": 0}',
    '- "thought": one or two short sentences in first person: your read and why you pick this move.',
    '- "action": choose only one action listed under Your legal actions right now.',
    '- "raise_to": for bet, raise, or all_in, the TOTAL chips your bet this round will be after the move (not the extra amount). For other actions write 0.'
  );

  const lines = [];
  lines.push(`Hand ${state.handNumber} of ${r.maxHands} — ${STREET_LABELS[state.street]} — blinds ${r.smallBlind}/${r.bigBlind}`);
  lines.push(`Your hole cards: ${seat.hole.map(cardLabel).join(' ')}`);
  lines.push(`Community cards: ${state.board.length ? state.board.map(cardLabel).join(' ') : '(none yet)'}`);
  const facts = computeHandFacts(state, idx);
  lines.push(`Engine hand facts: ${facts.madeHand}`);
  lines.push(`Board pair facts: ${facts.boardPairs}${facts.sharedTrips ? `; ${facts.sharedTrips}` : ''}`);
  lines.push(`Cards remaining to be dealt: ${facts.remainingToDeal}`);
  lines.push(`Draw facts: ${facts.draws}`);
  lines.push(`Pot: ${state.pot} chips. It costs ${legal.callAmount} chips to call.`);
  lines.push('Table (clockwise, starting with you):');
  for (let k = 0; k < state.seats.length; k++) {
    const i = (idx + k) % state.seats.length;
    const s = state.seats[i];
    const tags = [];
    if (i === idx) tags.push('YOU');
    if (i === state.button) tags.push('dealer');
    if (i === sb) tags.push('small blind');
    if (i === bb) tags.push('big blind');
    if (!s.inHand) tags.push('out of chips');
    else if (s.folded) tags.push('folded');
    if (s.allIn) tags.push('all in');
    let line = `- ${s.name}${tags.length ? ` [${tags.join(', ')}]` : ''}: ${s.stack} chips`;
    if (s.bet > 0) line += `, ${s.bet} bet this round`;
    lines.push(line);
  }
  lines.push('Street history (engine-recorded actions):');
  lines.push(summarizeStreetHistory(state));
  lines.push('', 'Your legal actions right now:', describeLegal(legal), '', 'What is your move?');

  return [
    { role: 'system', content: system.join('\n') },
    { role: 'user', content: lines.join('\n') },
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
  think = false,
  signal,
  onDelta,
  retry = null,
  ...promptArgs
}) {
  const messages = buildDecisionMessages(promptArgs);
  if (retry?.reason) {
    messages.push({
      role: 'user',
      content: `Your last answer was not accepted: ${retry.reason}\nYour legal actions are:\n${describeLegal(promptArgs.legal)}\nAnswer again with only the JSON object.`,
    });
  }
  const baseBody = { model, messages, think, format: DECISION_SCHEMA, options: { temperature: 0.8, top_p: 0.95 } };

  let out;
  try {
    out = await chatWithFallback({ provider, baseUrl, body: baseBody, signal, onDelta, timeoutMs: DECISION_TIMEOUT_MS });
  } catch (e) {
    if (e.name === 'AbortError' && signal?.aborted) throw e;
    const why = e.name === 'TimeoutError' ? `timed out after ${Math.round(DECISION_TIMEOUT_MS / 1000)} s` : e.message;
    return { failed: true, error: why, thought: `(No answer from ${model}: ${why}.)`, thinking: '', raw: '', attempts: 1 };
  }

  let parsed = parseDecision(out.content);
  let attempts = 1;
  if (!parsed.ok) {
    attempts = 2;
    messages.push({ role: 'assistant', content: out.content || '' });
    messages.push({
      role: 'user',
      content: `Your reply could not be used (${parsed.error}). Reply with ONLY the JSON object, for example: {"thought": "I call because the price is good.", "action": "call", "raise_to": 0}`,
    });
    try {
      const second = await chatWithFallback({ provider, baseUrl, body: { ...baseBody, messages }, signal, onDelta, timeoutMs: DECISION_TIMEOUT_MS });
      out = { thinking: out.thinking + second.thinking, content: second.content };
      parsed = parseDecision(second.content);
    } catch (e) {
      if (e.name === 'AbortError' && signal?.aborted) throw e;
    }
  }
  if (!parsed.ok) {
    return { failed: true, error: parsed.error, thought: `(No usable answer from ${model}.)`, thinking: out.thinking || '', raw: out.content || '', attempts };
  }
  return { ...parsed.value, thinking: out.thinking || '', raw: out.content || '', failed: false, attempts };
}

// ---------- memory notes ----------

export function buildMemoryMessages({ name, opponents, memory = '', handSummary, verifiedShowdownHands = [] }) {
  const system = [
    `You are ${name}, a poker player at a 3-player No-Limit Hold'em table. You keep a short private notebook to improve your game.`,
    "Write honest, specific notes about your own play and about your opponents' strengths and weaknesses. Maximum 150 words. Plain text only, no markdown.",
    'The engine-verified hand facts below are authoritative. Never invent or infer an opponent hand. Only describe an opponent hand if its shown cards and computed hand name appear in the verified showdown facts. Remove any old note that conflicts with these facts.',
    'Use this layout:',
    'SELF: ...',
    ...opponents.map((o) => `${o.toUpperCase()}: ...`),
  ].join('\n');
  const user = [
    'Latest hand — engine-verified facts and actions:',
    handSummary,
    `Verified showdown hands: ${verifiedShowdownHands.length
      ? verifiedShowdownHands.map((h) => `${h.name}: ${h.hole.map(cardLabel).join(' ')} (${h.handName})`).join('; ')
      : 'none; no opponent cards were shown'}`,
    '',
    'Your notes so far:',
    (memory && memory.trim()) || '(none yet)',
    '',
    'Rewrite your notes now. Keep what is still true, add what this hand taught you, drop what is stale. Maximum 150 words.',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

const HAND_CLAIM = /\b(pair|two pair|three of a kind|trips|set|straight|flush|full house|four of a kind|quads|straight flush)\b/i;

export function sanitizeMemoryNotes(text, { opponents = [], verifiedShowdownHands = [] } = {}) {
  const shown = new Map(verifiedShowdownHands.map((h) => [h.name.toLowerCase(), h]));
  return String(text || '').split('\n').map((line) => {
    const match = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!match || !HAND_CLAIM.test(match[2])) return line;
    const opponent = opponents.find((name) => name.toLowerCase() === match[1].trim().toLowerCase());
    if (!opponent) return line;
    const fact = shown.get(opponent.toLowerCase());
    if (!fact) return `${match[1].trim()}: no hand was shown; keep notes to observed actions.`;
    return `${match[1].trim()}: engine showed ${fact.hole.map(cardLabel).join(' ')}; computed hand was ${fact.handName}.`;
  }).join('\n').slice(0, 1600);
}

export async function updateMemory({ provider = 'ollama', baseUrl = DEFAULT_BASE_URL, model, name, opponents, memory = '', handSummary, verifiedShowdownHands = [], signal }) {
  const messages = buildMemoryMessages({ name, opponents, memory, handSummary, verifiedShowdownHands });
  const timeout = AbortSignal.timeout(MEMORY_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetch(localApi('chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, baseUrl: trimUrl(baseUrl), body: { model, messages, stream: false, think: false, options: { temperature: 0.3 } } }),
      signal: combined,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(`Could not contact local model bridge for ${trimUrl(baseUrl)}.`);
  }
  if (!res.ok) throw new Error(`Model server error ${res.status} while updating memory`);
  const data = await res.json();
  const text = String(data?.message?.content || '').trim();
  if (!text) throw new Error('Empty memory answer');
  return sanitizeMemoryNotes(text, { opponents, verifiedShowdownHands });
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
    const to = Math.round((state.currentBet + Math.max(state.pot + legal.toCall, state.rules.bigBlind * 2)) / 10) * 10;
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
