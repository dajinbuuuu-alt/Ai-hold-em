// js/app.js — page wiring: setup dialog, table rendering, match loop, pause, step, speed.

import * as engine from './engine.js';
import * as ai from './ai.js';
import * as store from './memory.js';
import { RANK_CHARS, SUITS, isRed, rankOf, suitOf, cardLabel } from './poker.js';

const $ = (id) => document.getElementById(id);

const SEAT_HUES = ['#7dd3fc', '#fcd34d', '#f9a8d4'];
const SPEED = [
  { act: 2800, deal: 1400, hand: 5500 }, // Slow
  { act: 1100, deal: 700, hand: 3800 }, // Normal
  { act: 300, deal: 350, hand: 1800 }, // Fast
  { act: 0, deal: 80, hand: 900 }, // Max
];
const DEMO_PLAYERS = [
  { name: 'qwen3 8b', model: 'demo' },
  { name: 'dolphin 7b', model: 'demo' },
  { name: 'dolphin 8b', model: 'demo' },
];
const ABORT = Symbol('abort');

let setup = store.loadSetup({ baseUrl: ai.DEFAULT_BASE_URL, seats: [null, null, null], demo: false });
if (!Array.isArray(setup.seats) || setup.seats.length !== 3) setup.seats = [null, null, null];
if (!setup.baseUrl) setup.baseUrl = ai.DEFAULT_BASE_URL;

let state = null;
let cfg = null;
let speedIdx = 1;
let paused = false;
let stepPending = false;
let resumeWaiters = [];
let currentRun = 0;
let abortCtl = null;
let running = false;
let thinkingSeat = null;
let memoryBusy = [false, false, false];
let lastLogLen = 0;
let seatEls = [];
let panelEls = [];
let availableModels = [];
let autoStartOnDiscovery = true;
let setupReq = 0;
let toastTimer = null;

// ---------- small helpers ----------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeCard(c, extra = '') {
  const d = el('div', `card${isRed(c) ? ' red' : ''}${extra ? ' ' + extra : ''}`);
  d.append(el('span', 'rk', RANK_CHARS[rankOf(c)]), el('span', 'st', SUITS[suitOf(c)]));
  return d;
}

function displayName(model) {
  const [base, tag] = String(model).split(':');
  return tag ? `${base} ${tag}` : base;
}

function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 3600);
}

const speed = () => SPEED[speedIdx] || SPEED[1];
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function checkRun(runId) {
  if (runId !== currentRun) throw ABORT;
}

function wake() {
  const list = resumeWaiters;
  resumeWaiters = [];
  for (const f of list) f();
}

async function waitWhilePaused(runId) {
  while (paused && !stepPending) {
    await new Promise((res) => resumeWaiters.push(res));
    checkRun(runId);
  }
  checkRun(runId);
}

// ---------- building the table and panels ----------

function buildTable() {
  const box = $('seats');
  box.innerHTML = '';
  seatEls = cfg.players.map((p, i) => {
    const root = el('div', `seat seat-${i}`);
    root.style.setProperty('--hue', SEAT_HUES[i]);
    const head = el('div', 'seat-head');
    const name = el('span', 'seat-name', p.name);
    const dealer = el('span', 'dealer', 'D');
    dealer.title = 'Dealer button';
    head.append(name, dealer);
    const model = el('div', 'seat-model', p.model);
    const cards = el('div', 'seat-cards');
    const handName = el('div', 'seat-handname');
    const foot = el('div', 'seat-foot');
    const stack = el('span', 'seat-stack');
    const bet = el('span', 'seat-bet');
    foot.append(stack, bet);
    const status = el('div', 'seat-status');
    root.append(head, model, cards, handName, foot, status);
    box.append(root);
    return { root, dealer, cards, handName, stack, bet, status };
  });
}

function buildPanels() {
  const box = $('panels');
  box.innerHTML = '';
  panelEls = cfg.players.map((p, i) => {
    const root = el('section', 'panel');
    root.style.setProperty('--hue', SEAT_HUES[i]);

    const head = el('div', 'panel-head');
    const dot = el('span', 'p-dot');
    const titles = el('div', 'p-titles');
    const name = el('div', `p-name seat-${i}`, p.name);
    const model = el('div', 'p-model', p.model);
    titles.append(name, model);
    const pstate = el('span', 'p-state', 'waiting');
    head.append(dot, titles, pstate);

    const live = el('div', 'p-live');
    live.hidden = true;
    const liveLabel = el('div', 'p-label', 'Private thinking');
    const liveText = el('pre', 'p-live-text');
    live.append(liveLabel, liveText);

    const thinking = el('details', 'p-thinking');
    thinking.hidden = true;
    const thinkingText = el('pre', 'p-thinking-text');
    thinking.append(el('summary', '', 'Private thinking'), thinkingText);

    const thought = el('div', 'p-thought');
    thought.hidden = true;
    const thoughtText = el('div', 'p-thought-text');
    thought.append(el('div', 'p-label', 'Thought'), thoughtText);

    const action = el('div', 'p-action');
    action.hidden = true;

    const memory = el('details', 'p-memory');
    const memSum = el('summary', '', 'Memory');
    const memText = el('pre', 'p-memory-text');
    memory.append(memSum, memText);

    root.append(head, live, thinking, thought, action, memory);
    box.append(root);
    return { root, pstate, live, liveLabel, liveText, thinking, thinkingText, thought, thoughtText, action, memory, memSum, memText };
  });
}

// ---------- rendering ----------

function renderAll() {
  if (!state || !seatEls.length) return;
  renderHeader();
  renderSeats();
  renderCenter();
  renderBanner();
  renderLog();
  renderPanels();
  syncControls();
}

function renderHeader() {
  const r = state.rules;
  const chips = [];
  if (state.phase === 'matchover' && state.matchResult) {
    $('matchInfo').textContent = state.matchResult.text;
    chips.push({ text: `Hand ${state.handNumber} of ${r.maxHands}` });
  } else {
    $('matchInfo').textContent = state.handNumber === 0 ? 'Ready to deal' : `Hand ${state.handNumber} of ${r.maxHands}`;
    if (state.street) chips.push({ text: engine.STREET_LABELS[state.street] });
  }
  const level = state.handNumber > 0 ? state.blindAmounts : engine.blindsForHand(1);
  chips.push({ text: `Blinds ${level.smallBlind}/${level.bigBlind}` });
  if (cfg.demo) chips.push({ text: 'Demo players' });
  if (running && paused) chips.push({ text: stepPending ? 'Stepping' : 'Paused', cls: 'paused' });
  const box = $('matchSub');
  box.innerHTML = '';
  for (const c of chips) box.append(el('span', 'chiplet' + (c.cls ? ' ' + c.cls : ''), c.text));
}

function renderSeats() {
  const result = state.handNumber > 0 ? state.handResult : null;
  for (let i = 0; i < state.seats.length; i++) {
    const s = state.seats[i];
    const e = seatEls[i];
    if (!e) continue;
    const active = state.phase === 'betting' && state.toAct === i;
    const winner = !!result && result.winners.includes(i);
    e.root.classList.toggle('active', active);
    e.root.classList.toggle('thinking', thinkingSeat === i);
    e.root.classList.toggle('folded', s.folded && s.inHand);
    e.root.classList.toggle('out', !s.inHand && state.handNumber > 0);
    e.root.classList.toggle('winner', winner);
    e.dealer.classList.toggle('show', state.button === i && state.handNumber > 0);

    e.cards.innerHTML = '';
    if (s.inHand) {
      for (const c of s.hole) e.cards.append(makeCard(c));
    } else {
      e.cards.append(el('div', 'card empty'), el('div', 'card empty'));
    }
    e.handName.textContent = result && s.revealed ? s.handName : '';
    e.stack.textContent = `${s.stack.toLocaleString()} chips`;
    e.bet.textContent = s.bet > 0 ? `Bet ${s.bet}` : '';

    let status = '';
    if (state.handNumber > 0 && !s.inHand) status = 'Out of chips';
    else if (thinkingSeat === i) status = 'Thinking…';
    else if (active) status = 'To act';
    else if (s.folded && s.inHand) status = 'Folded';
    else if (s.allIn) status = 'All in';
    else if (state.phase === 'betting') status = 'Waiting';
    e.status.textContent = status;
  }
}

function renderCenter() {
  $('pot').textContent = `Pot ${state.pot}`;
  const board = $('board');
  board.innerHTML = '';
  for (let k = 0; k < 5; k++) {
    if (state.board[k] !== undefined) board.append(makeCard(state.board[k], 'big'));
    else board.append(el('div', 'card big empty'));
  }
  $('street').textContent = state.street ? engine.STREET_LABELS[state.street] : 'Set up the table to start';
}

function renderBanner() {
  const b = $('banner');
  b.innerHTML = '';
  if (state.phase === 'matchover' && state.matchResult) {
    b.hidden = false;
    b.className = 'banner final';
    b.append(el('div', 'banner-main', state.matchResult.text));
    if (state.handResult) b.append(el('div', 'banner-sub', `Last hand: ${state.handResult.text}`));
  } else if (state.phase === 'handover' && state.handResult) {
    b.hidden = false;
    b.className = 'banner';
    b.append(el('div', 'banner-main', state.handResult.text));
    if (state.handResult.wentToShowdown) {
      const sub = state.handResult.reveals.map((r) => `${state.seats[r.seat].name}: ${r.handName}`).join('   |   ');
      b.append(el('div', 'banner-sub', sub));
    }
  } else {
    b.hidden = true;
  }
}

function renderLog() {
  const box = $('log');
  if (state.log.length === lastLogLen) return;
  if (state.log.length < lastLogLen) {
    box.innerHTML = '';
    lastLogLen = 0;
  }
  for (let k = lastLogLen; k < state.log.length; k++) {
    const entry = state.log[k];
    const isHandStart = entry.seat === null && entry.text.startsWith('Hand ');
    const line = el('div', `log-line${entry.seat === null ? ' system' : ''}${isHandStart ? ' hand-start' : ''}`);
    if (entry.seat !== null) {
      line.append(el('span', `who seat-${entry.seat}`, state.seats[entry.seat].name), document.createTextNode(' ' + entry.text));
    } else {
      line.textContent = entry.text;
    }
    box.append(line);
  }
  lastLogLen = state.log.length;
  box.scrollTop = box.scrollHeight;
}

function renderPanels() {
  if (!state || !panelEls.length) return;
  for (let i = 0; i < state.seats.length; i++) {
    const s = state.seats[i];
    const p = panelEls[i];
    if (!p) continue;
    const active = state.phase === 'betting' && state.toAct === i;
    const live = thinkingSeat === i;

    let pstate;
    if (memoryBusy[i]) pstate = 'Updating memory…';
    else if (live) pstate = s.thinking ? 'Thinking…' : 'Answering…';
    else if (active) pstate = 'To act';
    else if (state.handNumber > 0 && !s.inHand) pstate = 'Out';
    else if (s.folded && s.inHand) pstate = 'Folded';
    else if (s.allIn && state.phase === 'betting') pstate = 'All in';
    else if (state.phase === 'matchover' && state.matchResult?.champions.includes(i)) pstate = 'Match winner';
    else if (state.phase === 'handover' || state.phase === 'matchover') pstate = 'Hand over';
    else pstate = 'Waiting';
    p.pstate.textContent = pstate;
    p.root.classList.toggle('live', live);
    p.root.classList.toggle('active', active || live);
    p.root.classList.toggle('dim', s.folded && s.inHand && state.phase === 'betting' && !live);

    if (live) {
      p.live.hidden = false;
      refreshLive(i);
    } else {
      p.live.hidden = true;
    }

    const showThinking = !live && !!s.thinking;
    p.thinking.hidden = !showThinking;
    if (showThinking) p.thinkingText.textContent = s.thinking;

    const showThought = !live && !!s.lastThought;
    p.thought.hidden = !showThought;
    if (showThought) p.thoughtText.textContent = s.lastThought;

    const showAction = !live && !!s.lastAction;
    p.action.hidden = !showAction;
    if (showAction) p.action.textContent = `Last move: ${s.lastAction}`;

    const entry = store.getMemoryEntry(s.model);
    if (entry?.notes) {
      const words = entry.notes.split(/\s+/).filter(Boolean).length;
      p.memSum.textContent = `Memory, ${words} words${entry.hand ? `, updated after hand ${entry.hand}` : ''}`;
      p.memText.textContent = entry.notes;
      p.memText.classList.remove('empty');
    } else {
      p.memSum.textContent = 'Memory, no notes yet';
      p.memText.textContent = cfg.demo
        ? 'Demo players do not keep memory.'
        : 'After each hand this model writes what it learned about itself and its opponents.';
      p.memText.classList.add('empty');
    }
  }
}

function refreshLive(i) {
  if (!state || thinkingSeat !== i) return;
  const s = state.seats[i];
  const p = panelEls[i];
  if (!p) return;
  p.liveLabel.textContent = s.thinking ? 'Private thinking, live' : 'Answer, live';
  const text = s.thinking + (s.raw ? (s.thinking ? '\n\n' : '') + s.raw : '');
  p.liveText.textContent = text || '…';
  p.liveText.scrollTop = p.liveText.scrollHeight;
}

function syncControls() {
  const hasMatch = !!state;
  $('btnStartPause').disabled = !hasMatch || !running;
  $('btnStartPause').textContent = !running ? 'Start' : paused ? 'Resume' : 'Pause';
  $('btnStep').disabled = !(hasMatch && running && paused && state.phase === 'betting');
  $('btnRematch').disabled = !hasMatch;
  $('speedSel').value = String(speedIdx);
  $('logHint').textContent = running ? (paused ? 'Paused' : '') : state?.phase === 'matchover' ? 'Match over' : '';
}

// ---------- match loop ----------

function stopRun() {
  currentRun += 1;
  if (abortCtl) {
    abortCtl.abort();
    abortCtl = null;
  }
  running = false;
  thinkingSeat = null;
  paused = false;
  stepPending = false;
  wake();
}

function startMatch(nextCfg) {
  stopRun();
  cfg = nextCfg;
  state = engine.createMatch(cfg.players);
  lastLogLen = 0;
  $('log').innerHTML = '';
  $('banner').hidden = true;
  thinkingSeat = null;
  memoryBusy = [false, false, false];
  paused = false;
  stepPending = false;
  buildTable();
  buildPanels();
  abortCtl = new AbortController();
  running = true;
  const runId = currentRun;
  renderAll();
  playMatch(runId);
}

async function playOneAction(runId) {
  const i = state.toAct;
  const seat = state.seats[i];
  const legal = engine.getLegal(state, i);
  const legalActions = cfg.demo ? [] : ai.buildLegalActions(state, i);
  const decisionState = cfg.demo ? null : ai.buildDecisionState(state, i, legalActions);
  thinkingSeat = i;
  seat.thinking = '';
  seat.raw = '';
  seat.lastThought = '';
  seat.lastAction = null;
  renderPanels();
  renderSeats();
  syncControls();

  const onDelta = (d) => {
    if (runId !== currentRun) return;
    if (d.thinking) seat.thinking += d.thinking;
    if (d.content) seat.raw += d.content;
    refreshLive(i);
  };
  const ask = () => (cfg.demo
    ? ai.demoDecide({ state, seat: i, legal, onDelta, signal: abortCtl?.signal })
    : ai.decide({
      baseUrl: seat.baseUrl || cfg.baseUrl,
      provider: seat.provider || cfg.provider || 'ollama',
      model: seat.model,
      state,
      seat: i,
      legalActions,
      think: ai.isThinkingModel(seat.model),
      onDelta,
      signal: abortCtl?.signal,
    }));

  let decision = await ask();
  if (runId !== currentRun) return;

  const option = cfg.demo ? null : legalActions.find((item) => item.key === decision.action);
  const move = cfg.demo ? decision : option?.mode === 'raise'
    ? { action: 'raise', raise_to: option.amount }
    : { action: option?.mode || 'check' };
  let result = decision.failed ? { ok: false, error: decision.error } : engine.act(state, i, move);
  if (!result.ok) {
    const fallback = cfg.demo
      ? (legal.canCheck ? 'check' : (legal.callAmount / Math.max(1, state.pot + legal.callAmount) <= 0.25 ? 'call' : 'fold'))
      : ai.fallbackAction(legalActions, decisionState.pot_odds_pct);
    const why = decision.failed ? decision.error : result.error;
    seat.lastThought = `(Auto ${fallback}: no legal move came back. ${why})`;
    const fallbackOption = cfg.demo ? null : legalActions.find((item) => item.key === fallback);
    const fallbackMove = cfg.demo ? { action: fallback } : fallbackOption?.mode === 'raise'
      ? { action: 'raise', raise_to: fallbackOption.amount }
      : { action: fallbackOption?.mode || 'check' };
    decision = { thought: seat.lastThought, action: fallback, raw: decision.raw || '' };
    result = engine.act(state, i, fallbackMove);
    if (!result.ok) throw new Error(`Fallback move failed: ${result.error}`);
  } else {
    seat.lastThought = decision.thought || '';
  }
  seat.raw = decision.raw || '';
  thinkingSeat = null;
  renderAll();
}

async function updateMemories(runId) {
  if (cfg.demo) return;
  const hand = state.finishedHands[state.finishedHands.length - 1];
  if (!hand) return;
  for (const s of state.seats) memoryBusy[s.seat] = true;
  renderPanels();
  const counters = Object.fromEntries(state.seats.map((s) => [s.name, { ...s.stats }]));
  const streetsReached = [...new Set(state.handLog.map((entry) => entry.street).filter(Boolean))]
    .map((street) => engine.STREET_LABELS[street]);
  if (hand.result.wentToShowdown) streetsReached.push('Showdown');
  const actionLogLines = state.handLog.filter((entry) => entry.seat !== null)
    .map((entry) => `${state.seats[entry.seat].name} ${entry.text}`);
  const shownCards = hand.result.wentToShowdown
    ? hand.result.reveals.map((r) => `${state.seats[r.seat].name}: ${r.hole.map(cardLabel).join(' ')} (${r.handName})`)
    : 'none';
  const updater = state.seats[0];
  try {
    const result = await ai.updateMemory({
      baseUrl: updater.baseUrl || cfg.baseUrl,
      provider: updater.provider || cfg.provider || 'ollama',
      model: updater.model,
      actionLogLines,
      streetsReached,
      shownCards,
      counters,
      signal: abortCtl?.signal,
    });
    if (runId !== currentRun) return;
    for (const s of state.seats) {
      const note = result.notes[s.name] ?? store.getNotes(s.model);
      store.setNotes(s.model, note, { hand: hand.handNumber, counters: { ...s.stats } });
    }
    if (result.rejected.length) console.warn('Memory notes rejected for', result.rejected.join(', '), result.error);
  } catch (e) {
    if (runId !== currentRun) return;
    console.warn('Memory update failed for match notes', e);
    for (const s of state.seats) store.setNotes(s.model, store.getNotes(s.model), { hand: hand.handNumber, counters: { ...s.stats } });
  } finally {
    for (const s of state.seats) memoryBusy[s.seat] = false;
    if (runId === currentRun) renderPanels();
  }
}

async function playMatch(runId) {
  try {
    while (runId === currentRun) {
      await waitWhilePaused(runId);
      engine.startHand(state);
      thinkingSeat = null;
      renderAll();
      await sleep(speed().deal);
      checkRun(runId);

      while (state.phase === 'betting') {
        await waitWhilePaused(runId);
        stepPending = false;
        await playOneAction(runId);
        if (state.phase === 'betting') {
          await sleep(speed().act);
          checkRun(runId);
        }
      }

      renderAll();
      await sleep(speed().hand);
      checkRun(runId);

      if (state.phase === 'handover') {
        await updateMemories(runId);
        checkRun(runId);
      }
      if (state.phase === 'matchover') {
        running = false;
        renderAll();
        return;
      }
      renderAll();
    }
  } catch (e) {
    if (e === ABORT || runId !== currentRun || e?.name === 'AbortError') return;
    console.error(e);
    running = false;
    thinkingSeat = null;
    toast(`Something went wrong: ${e.message}`);
    renderAll();
  }
}

// ---------- setup dialog ----------

function pickModels(models, saved) {
  const out = [null, null, null];
  const used = new Set();
  saved.forEach((id, i) => {
    if (id && models.some((m) => m.id === id) && !used.has(id)) {
      out[i] = id;
      used.add(id);
    }
  });
  const prefs = [/qwen3/i, /dolphin.*7b/i, /dolphin.*8b/i];
  const choose = (re) => models.find((m) => re.test(m.name) && !used.has(m.id)) || models.find((m) => !used.has(m.id)) || null;
  for (let i = 0; i < 3; i++) {
    if (!out[i]) {
      const m = choose(prefs[i]);
      if (m) {
        out[i] = m.id;
        used.add(m.id);
      }
    }
  }
  return out;
}

function showSetupError(message) {
  const box = $('setupError');
  box.textContent = message;
  box.hidden = !message;
}

function syncDemoLock() {
  const demo = $('demoChk').checked;
  ['pick0', 'pick1', 'pick2'].forEach((id) => {
    $(id).disabled = demo || !availableModels.length;
  });
  $('btnStartMatch').disabled = !demo && availableModels.length < 3;
}

async function refreshModels() {
  const req = ++setupReq;
  const dot = $('connDot');
  const text = $('connText');
  dot.className = 'dot wait';
  text.textContent = 'Checking local model servers…';
  showSetupError('');
  try {
    const result = await ai.discoverModels();
    if (req !== setupReq) return;
    availableModels = result.models || [];
    const picks = pickModels(availableModels, setup.seats);
    ['pick0', 'pick1', 'pick2'].forEach((id, i) => {
      const sel = $(id);
      sel.innerHTML = '';
      if (!availableModels.length) sel.append(new Option('No local models found', ''));
      for (const m of availableModels) sel.append(new Option(`${m.name} · ${m.label}`, m.id));
      sel.value = picks[i] || '';
    });
    dot.className = availableModels.length ? 'dot ok' : 'dot bad';
    const found = result.servers?.filter((s) => s.ok).map((s) => `${s.label}: ${s.models.length} model${s.models.length === 1 ? '' : 's'}`) || [];
    text.textContent = availableModels.length ? `Found ${availableModels.length} model${availableModels.length === 1 ? '' : 's'}${found.length ? ` (${found.join('; ')})` : ''}.` : 'No models found on the checked local servers.';
    if (availableModels.length < 3) {
      const checked = (result.servers || []).map((s) => `${s.label} ${s.ok ? `answered with ${s.models.length} model${s.models.length === 1 ? '' : 's'}` : 'did not answer'}`).join('; ');
      showSetupError(`A match needs three different models. Checked Ollama at localhost:11434 and 127.0.0.1:8790, plus the OpenAI-style server at 127.0.0.1:8000/v1. ${checked || 'No server returned a model list'}. Start Ollama or one of those model servers, then press Retry. Demo mode works without a server.`);
    }
    syncDemoLock();
    if (autoStartOnDiscovery && availableModels.length >= 3) {
      autoStartOnDiscovery = false;
      startFromSetup();
    }
  } catch (e) {
    if (req !== setupReq) return;
    availableModels = [];
    dot.className = 'dot bad';
    text.textContent = 'Could not check local model servers.';
    showSetupError(`The game checked Ollama at localhost:11434 and 127.0.0.1:8790, plus 127.0.0.1:8000/v1, but model discovery failed (${e.message}). Start Ollama or the model server, then press Retry.`);
    ['pick0', 'pick1', 'pick2'].forEach((id, i) => {
      const sel = $(id);
      sel.innerHTML = '';
      sel.append(new Option('No local models found', ''));
      sel.value = '';
    });
    syncDemoLock();
  }
}

function openSetup() {
  $('demoChk').checked = !!setup.demo;
  $('setupDialog').showModal();
  refreshModels();
}

function startFromSetup() {
  const demo = $('demoChk').checked;
  const seats = ['pick0', 'pick1', 'pick2'].map((id) => $(id).value.trim());
  if (!demo) {
    if (availableModels.length < 3 || seats.some((s) => !s)) {
      showSetupError('A match needs three different local models. Start a model server with three models, then press Retry.');
      return;
    }
    if (new Set(seats).size !== 3) {
      showSetupError('Pick three different models, one per seat.');
      return;
    }
  }
  const players = demo ? DEMO_PLAYERS : seats.map((id) => availableModels.find((m) => m.id === id)).map((m) => ({ name: displayName(m.name), model: m.name, provider: m.provider, baseUrl: m.baseUrl }));
  const baseUrl = ai.DEFAULT_BASE_URL;
  setup = { baseUrl, demo, seats };
  store.saveSetup(setup);
  $('setupDialog').close();
  startMatch({ baseUrl, demo, players });
}

// ---------- events and boot ----------

function wireEvents() {
  $('btnStartPause').addEventListener('click', () => {
    if (!running) return;
    if (paused) {
      paused = false;
      stepPending = false;
      wake();
    } else {
      paused = true;
      stepPending = false;
    }
    renderHeader();
    renderPanels();
    syncControls();
  });
  $('btnStep').addEventListener('click', () => {
    if (!state || !running || !paused || state.phase !== 'betting') return;
    stepPending = true;
    wake();
    renderHeader();
    syncControls();
  });
  $('btnRematch').addEventListener('click', () => {
    if (cfg) {
      store.clearMemory();
      startMatch(cfg);
    }
  });
  $('btnForget').addEventListener('click', () => {
    if (!confirm('Clear the memory notes of every model? This cannot be undone.')) return;
    store.clearMemory();
    renderPanels();
    toast('Memory cleared for every model.');
  });
  $('btnSetup').addEventListener('click', () => { autoStartOnDiscovery = false; openSetup(); });
  $('btnCancelSetup').addEventListener('click', () => $('setupDialog').close());
  $('btnStartMatch').addEventListener('click', startFromSetup);
  $('btnRefresh').addEventListener('click', refreshModels);
  $('demoChk').addEventListener('change', syncDemoLock);
  $('speedSel').addEventListener('change', (e) => {
    speedIdx = Number(e.target.value) || 0;
  });
}

function boot() {
  wireEvents();
  syncControls();
  $('speedSel').value = String(speedIdx);
  openSetup();
}

boot();
