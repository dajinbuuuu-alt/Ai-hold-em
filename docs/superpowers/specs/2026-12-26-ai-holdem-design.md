# AI Hold'em: Design

Date: 2026-12-26
Status: Approved (approach chosen by the user: static web page for GitHub Pages; "10 games" = 10 hands)

## Intent

Three local models (Qwen 3, Dolphin 7B, Dolphin 8B) play Texas Hold'em against each other in Ollama. No human sits at the table. The user watches everything: all hole cards, each model's private thinking, each model's written reason, every bet, and the memory each model builds about itself and the other two.

## Why

The user wants to see how their local models reason, bet, and learn about each other over time.

## Goals

1. Real No-Limit Texas Hold'em: dealer button rotates, blinds 10/20, four betting rounds (pre-flop, flop, turn, river), correct hand ranking (best 5 of 7 cards), side pots, all-in, split pots.
2. Match: all models start with 1,000 chips. Play up to 10 hands. If one model holds all 3,000 chips, the match ends at once and that model wins. After 10 hands, the chip leader wins.
3. Fair information: a model sees only its own hole cards and the shared board. The user sees every card.
4. Thoughts: before each action, the model writes a short reason. Qwen 3 runs with thinking on, and its private thinking streams live. The Dolphin models show their written reason only.
5. Memory: after each hand, each model writes notes on its own play and on the others' strengths and weaknesses. Notes stay in the browser, show on screen, and go into later hands and later matches.
6. Control: Start, Pause, Step (one action), speed control, Rematch (chips back to 1,000, memory kept), Forget memory.
7. The game is a static web page hosted on GitHub Pages. The user opens the page in a browser on the same computer that runs Ollama.

## Non-goals and anti-goals

- No human seat. No login. No database. No real money.
- No server code is needed for the hosted game. Nothing secret lives in the repo.
- Not a poker strategy trainer. The models play with their own judgement.

## Constraints

- Models run in Ollama at `http://localhost:11434`. The browser calls Ollama directly.
- GitHub Pages serves HTTPS. Browsers allow HTTPS pages to call `http://localhost` (no mixed-content block). Ollama still needs `OLLAMA_ORIGINS` to allow the page's origin. The setup dialog and README explain this.
- Chrome, Edge, and Firefox work. Safari may block calls from an HTTPS page to localhost.
- Zero npm dependencies. Plain HTML, CSS, and ES modules. `package.json` exists only for `npm start` and `npm test`.
- Model names come from Ollama `/api/tags`. The user picks the three seats. The default pick matches "qwen3", "dolphin" 7B, and "dolphin" 8B.
- Local 7B-8B models take seconds per reply. Thinking streams live so the table never looks frozen.
- Models can reply badly. The game must always move on.
- Memory is kept in `localStorage` for the page's origin, keyed by model name.

## Approaches

### A. Static page on GitHub Pages, browser calls Ollama directly (chosen by the user)

- Files: `index.html`, `style.css`, `js/*.js`. No build step, no server.
- The rules engine, prompts, and memory all run in the browser.
- Local check uses the small `server.js` static server; it is not needed in production.
- Trade-off: calls to Ollama need `OLLAMA_ORIGINS` on the user's machine. Each browser keeps its own memory.

### B. Node server on the user's computer (first proposal, dropped)

- Zero-install `node server.js` with an SSE stream. Avoids CORS, but the game only runs locally and cannot be a GitHub Pages site.

### C. Python or React/Vite app

- More install steps and moving parts for a local viewer. Dropped.

## Design details

### Match rules

- Three seats (two if one model is out of chips). The dealer button moves one seat each hand. Small blind 10, big blind 20, fixed for the match.
- Up to 10 hands per match. A model that holds all 3,000 chips wins at once. After hand 10, the chip leader wins. A tie for the lead is a shared title.
- With two seats left, the dealer posts the small blind and acts first before the flop.

### One hand

- Deal 2 hole cards per seat. Then flop (3), turn (1), river (1), with a betting round after each deal.
- Action starts left of the big blind before the flop, and left of the button after it.
- Legal moves: fold, check (only when nothing is owed), call, raise to X (X between the minimum raise and the stack), all-in.
- A short all-in raise (less than a full raise) does not reopen betting for seats that already acted.
- Side pots are built when seats are all-in for different amounts. An uncalled bet goes back. Ties split the pot; odd chips go to the first winner left of the button.
- If all but one seat fold, the last seat wins without showing its cards. Otherwise showdown shows the best 5 of 7 cards.

### A model's turn

- Input: its hole cards, the board, the pot, each seat's stack and current bet, the dealer button, its legal moves, its memory notes, and short summaries of the last 3 hands of the match.
- Output asked for: JSON `{ "thought": "...", "action": "fold|check|call|raise|all_in", "raise_to": number }`. `thought` is one or two sentences.
- Ollama `/api/chat` is called with `stream: true` and a JSON schema `format`. Qwen 3 also gets `think: true`; its thinking text streams to the thoughts panel live. Other models get `think: false`.
- If the request fails because the model does not accept `think` or `format`, the client retries without that field.
- If the reply is not valid JSON or the move is illegal, the app asks once more with the list of legal moves. If it fails again, the model checks when it can, else folds.

### Memory and learning

- After each hand, each model gets its own view of the hand (its cards, the board, every action, showdown cards only if shown) and rewrites its memory notes: at most 150 words, about its own play and each opponent's strengths and weaknesses.
- Notes live in `localStorage` under the key `ai-holdem-memory-v1`, keyed by model name. The page shows them, and they go into that model's next prompts, including later matches.
- "Forget memory" clears the notes after a confirm. Notes stay across matches and page reloads.

### Screen

- Setup dialog on first load: three seat pickers filled from Ollama's model list, a Refresh button, a Demo mode checkbox, the Ollama address under Advanced, and a help block for `OLLAMA_ORIGINS`. A clear error if Ollama is not reachable.
- Table: three seats with model name, stack, bet, two face-up hole cards, dealer button, and status (thinking, folded, all-in, out). Board and pot in the middle. Winner cards highlighted at showdown.
- Thoughts: one panel per model. Live thinking text while it thinks, then its private thinking, written reason, last move, and memory notes.
- Header: hand number of 10, blinds, result. Controls: Start/Pause, Step, speed, Rematch, Forget memory, Setup.
- Action log: every move with seat, action, and amount; street cards and results.
- Demo mode: simple scripted players with fake live thinking, so the page works without Ollama.

### Files

- `index.html`, `style.css`: the page.
- `js/poker.js`: cards, deck, hand evaluator, hand names.
- `js/engine.js`: match and hand rules.
- `js/ai.js`: prompts, Ollama streaming client, reply parsing, memory prompt, demo players.
- `js/memory.js`: `localStorage` for memory and setup.
- `js/app.js`: UI, match loop, pause/step/speed.
- `server.js`: optional local static server on port 3000.
- `tests/*.test.mjs`: evaluator, engine, and reply-parsing checks with `node --test`.
- `README.md`: run steps, Ollama CORS setup, Pages setup.

### Calls made by the builder

- Blinds fixed at 10/20 for the whole match.
- Memory is keyed by model name, capped at 150 words, and rewritten (merged) each hand.
- Fallback on bad replies: check when possible, else fold.
- Server port 3000 for local use.
- A demo mode with scripted players, to check the app without models.

## Resolved questions

- "10 games": 10 hands of cards with chips carrying over between hands.
