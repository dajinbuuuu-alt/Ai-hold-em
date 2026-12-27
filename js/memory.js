// js/memory.js — browser storage for model memory notes and the last table setup.

const MEMORY_KEY = 'ai-holdem-memory-v1';
const SETUP_KEY = 'ai-holdem-setup-v1';

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked or full: the game still runs, notes just do not persist.
  }
}

export function getAllMemory() {
  const all = read(MEMORY_KEY, {});
  return all && typeof all === 'object' ? all : {};
}

export function getMemoryEntry(model) {
  return getAllMemory()[model] || null;
}

export function getNotes(model) {
  const entry = getMemoryEntry(model);
  return entry && typeof entry.notes === 'string' ? entry.notes : '';
}

export function setNotes(model, notes, meta = {}) {
  const all = getAllMemory();
  all[model] = { notes: String(notes || '').trim(), updatedAt: Date.now(), ...meta };
  write(MEMORY_KEY, all);
}

export function clearMemory() {
  try {
    localStorage.removeItem(MEMORY_KEY);
  } catch {
    // nothing to clear
  }
}

export function loadSetup(fallback) {
  const saved = read(SETUP_KEY, null);
  return saved && typeof saved === 'object' ? { ...fallback, ...saved } : { ...fallback };
}

export function saveSetup(setup) {
  write(SETUP_KEY, setup);
}
