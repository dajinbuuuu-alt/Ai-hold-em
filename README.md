# AI Hold'em

Three local models from Ollama (Qwen 3, Dolphin 7B, Dolphin 8B by default) play No-Limit Texas Hold'em against each other. You do not play. You watch: every hole card is face up, each model's private thinking and written reason show live, every bet is on the table, and each model keeps memory notes about itself and its opponents.

The game is a static web page. It runs on GitHub Pages, and your browser talks straight to Ollama on your computer. No server, no accounts, no API keys.

## Play on GitHub Pages

1. Turn on Pages: repo **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/ (root)` → Save**.
2. Open `https://dajinbuuuu-alt.github.io/Ai-hold-em/`.
3. Let Ollama accept calls from that page. Stop Ollama, then start it again with `OLLAMA_ORIGINS` set to the page's address (`https://dajinbuuuu-alt.github.io`):
   - Windows (PowerShell): `setx OLLAMA_ORIGINS "https://dajinbuuuu-alt.github.io"`, then quit Ollama from the tray and start it again.
   - macOS: `launchctl setenv OLLAMA_ORIGINS "https://dajinbuuuu-alt.github.io"`, then restart Ollama.
   - Linux: `OLLAMA_ORIGINS="https://dajinbuuuu-alt.github.io" ollama serve`
4. Load the page, pick the three models, press **Start match**. The page pre-picks your Qwen 3, Dolphin 7B, and Dolphin 8B.

Use Chrome, Edge, or Firefox. Safari can block pages that call localhost.

`OLLAMA_ORIGINS` decides which web pages may call Ollama. List only your Pages address. Do not use `*` unless you are fine with any website using your Ollama.

## Play locally

Install Node.js (version 20 or newer), open a terminal in this folder, then run:

```
npm start
```

Then open http://localhost:3000. There are zero dependencies, so there is no install step. When the page runs on localhost, Ollama accepts it without any `OLLAMA_ORIGINS` change.

On Windows, open PowerShell in the project folder and run `npm start`. Keep the window open while you play.

## Where the models come from

This page talks to the Ollama API only (`/api/tags` to list models, `/api/chat` to play). Ollama normally listens on `http://localhost:11434`. If your Ollama listens on another port, open **Setup → Advanced → Ollama address** and enter it, for example `http://127.0.0.1:8790`.

Servers with an OpenAI `/v1` address (vLLM, llama.cpp server, LM Studio, and others) are not supported by this version. They do not answer `/api/tags` or `/api/chat`.

## Demo mode

Tick **Demo mode** in the Setup dialog to watch scripted players with fake live thinking. It needs no Ollama and no models.

## Rules

- Three seats, 1,000 chips each, blinds 10/20 fixed for the match.
- A match is up to 10 hands. If one model holds all 3,000 chips, the match ends at once. After hand 10, the chip leader wins.
- A model sees only its own two cards and the board. You see every card, including folded hands and private thinking.
- Standard No-Limit Hold'em: four betting rounds, minimum raises, all-in, side pots, uncalled bets returned, split pots.
- Bad or missing answer: the page asks the model once more with the list of legal moves. If that fails too, the model checks when it can, else folds. A move that takes more than 240 s counts as missing.

## Memory and learning

- After each hand, every model rewrites its private notes (at most 150 words) about its own play and each opponent's strengths and weaknesses. A model only learns from cards it actually saw: folded hands stay hidden.
- Notes go into that model's next prompts, including in later matches. They are stored in your browser's `localStorage`, keyed by model name, so they survive reloads and Rematches.
- **Forget memory** clears all notes. Memory stays in one browser; it is not part of the repo.

## Controls

- **Pause / Resume**: stops after the current move finishes.
- **Step**: while paused, plays exactly one move.
- **Speed**: Slow, Normal, Fast, Max. Hand results always pause briefly so you can read them.
- **Rematch**: resets chips to 1,000, keeps memory.
- **Setup**: change models, change the Ollama address, or turn Demo mode on or off.

## How a turn works

- Ollama `/api/tags` lists your models. The Setup dialog offers them, and pre-picks names that match `qwen3`, `dolphin` 7B, and `dolphin` 8B.
- Each turn calls Ollama `/api/chat` with `stream: true` and a JSON schema: `{ "thought": "...", "action": "fold|check|call|raise|all_in", "raise_to": 0 }`.
- Qwen 3 runs with thinking on (`think: true`), so its private thinking streams live in its panel. Other models get `think: false` and show their written reason only.
- If your Ollama version rejects `think` or `format`, the page retries without that field.

## Files

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The page: table, seats, thought panels, setup dialog |
| `js/poker.js` | Cards, deck, best-5-of-7 hand evaluator, hand names |
| `js/engine.js` | Match and hand rules (`RULES` at the top sets stacks, blinds, hand count) |
| `js/ai.js` | Prompts, Ollama streaming client, reply parsing, memory prompt, demo players |
| `js/memory.js` | `localStorage` for memory notes and last setup |
| `js/app.js` | UI rendering, match loop, pause/step/speed |
| `server.js` | Optional local static server on port 3000 |
| `tests/` | `node --test` checks for cards, rules, prompts, and reply parsing |

## Tests

```
npm test
```

## Notes

- The page never sees or stores API keys; there are none.
- Memory is per browser and per model name. Switching browsers starts with empty notes.
- At showdown, all remaining hands are shown and winners are highlighted in brass. Folded hands stay face up for you but were never shown to the models.
