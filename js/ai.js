// js/ai.js — prompts, Ollama chat calls, reply parsing, memory notes, and demo players.

import { evaluate, cardLabel, rankOf } from './poker.js';
import { STREET_LABELS } from './engine.js';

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
    action: { type: 'string', enum: ['fold', 'check', 'call', 'raise', 'all_in'] },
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
  const lines = ['- fold: give up your hand'];
  if (legal.canCheck) lines.push('- check: pass and pay nothing');
  if (legal.canCall) {
    lines.push(legal.isAllInCall
      ? `- call ${legal.callAmount}: put in your last ${legal.callAmount} chips and go all in`
      : `- call ${legal.callAmount}: match the current bet`);
  }
  if (legal.canRaise) {
    if (legal.minRaiseTo >= legal.maxRaiseTo) {
      lines.push(`- raise to ${legal.maxRaiseTo}: go all in`);
    } else {
      lines.push(`- raise to X: X is your TOTAL bet this round after raising. X must be from ${legal.minRaiseTo} to ${legal.maxRaiseTo}. The current bet is ${legal.currentBet}.`);
    }
    lines.push(`- all_in: raise to ${legal.maxRaiseTo} and put in all your chips`);
  }
  return lines.join('\n');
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
  ];
  if (recentHands.length) {
    system.push('', 'How the last hands of this match went for you:');
    for (const h of recentHands) system.push(h, '');
  }
  system.push(
    '',
    'Answer with ONLY one JSON object in this exact shape:',
    '{"thought": "your reasoning here", "action": "fold | check | call | raise | all_in", "raise_to": 0}',
    '- "thought": one or two short sentences in first person: your read and why you pick this move.',
    '- "action": one of fold, check, call, raise, all_in. Only pick a move that is legal for you.',
    '- "raise_to": for action raise or all_in, the TOTAL chips your bet this round will be after you raise (not the extra amount). For other actions write 0.'
  );

  const lines = [];
  lines.push(`Hand ${state.handNumber} of ${r.maxHands} — ${STREET_LABELS[state.street]} — blinds ${r.smallBlind}/${r.bigBlind}`);
  lines.push(`Your hole cards: ${seat.hole.map(cardLabel).join(' ')}`);
  lines.push(`Community cards: ${state.board.length ? state.board.map(cardLabel).join(' ') : '(none yet)'}`);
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
  lines.push('This hand so far:');
  for (const e of state.handLog) lines.push(`- ${e.seat === null ? e.text : `${state.seats[e.seat].name} ${e.text}`}`);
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

export function buildMemoryMessages({ name, opponents, memory = '', handSummary }) {
  const system = [
    `You are ${name}, a poker player at a 3-player No-Limit Hold'em table. You keep a short private notebook to improve your game.`,
    "Write honest, specific notes about your own play and about your opponents' strengths and weaknesses. Maximum 150 words. Plain text only, no markdown.",
    'Use this layout:',
    'SELF: ...',
    ...opponents.map((o) => `${o.toUpperCase()}: ...`),
  ].join('\n');
  const user = [
    'Latest hand:',
    handSummary,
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

export async function updateMemory({ provider = 'ollama', baseUrl = DEFAULT_BASE_URL, model, name, opponents, memory = '', handSummary, signal }) {
  const messages = buildMemoryMessages({ name, opponents, memory, handSummary });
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
  return text.slice(0, 1600);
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
