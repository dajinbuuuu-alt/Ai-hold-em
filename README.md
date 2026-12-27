# AI Hold'em

Three local models play No-Limit Texas Hold'em against each other. You watch every hole card, bet, private thought and memory note. Dajin does not play a seat.

## Start on Windows

1. Install Node.js 20 or newer if it is not already installed.
2. Double-click `start.bat` in this project folder.
3. The game opens at http://localhost:3000. Leave the small command window open while playing.

The launcher starts the local server, waits for it to answer, and opens the page in your default browser. The page checks Ollama at `localhost:11434`, Ollama at `127.0.0.1:8790`, and an OpenAI-style API at `127.0.0.1:8000/v1`. It lists discovered models and fills the seats automatically. Ollama models are listed first. If fewer than three different models are found, start one of those model servers with more models and press **Retry**. The game does not need an `OLLAMA_ORIGINS` setting because browser requests go to the local game server.

From a terminal, `npm start` does the same thing as `start.bat`. To start only the server without opening a browser, run `node server.js`.

## Model servers

Ollama is checked at the default port 11434 and at port 8790. The OpenAI-compatible server at port 8000 is checked at `/v1/models` and receives chat requests at `/v1/chat/completions`. The local server bridges model requests so the browser only connects to `localhost:3000`.

The page automatically prefers model names matching Qwen 3, Dolphin 7B and Dolphin 8B for the three seats, then fills any remaining seats with other distinct discovered models. You can change the assignments in Setup. The OpenAI-compatible model `qwen3-coder-30b-a3b-colibri` can be selected like any other discovered model.

## Demo mode

Tick **Demo mode** in Setup to watch scripted players without a model server.

## Rules

- Three seats, 1,000 chips each. Blinds rise by hand: 10/20 (hands 1–3), 25/50 (4–6), 50/100 (7–8), then 100/200 (9–10).
- A match is up to 10 hands. If one model holds all 3,000 chips, the match ends at once. After hand 10, the chip leader wins.
- A model sees only its own two cards and the board. You see every card, including folded hands and private thinking.
- The engine gives each model its exact current best five, paired-board facts, draw outs, cards left to deal, and one action summary per street. A free check cannot be folded; the prompt says when checking closes the street or ends the river hand.
- Standard No-Limit Hold'em: four betting rounds, minimum raises, all-in, side pots, uncalled bets returned, split pots.
- Bad or missing answer: the page asks once more with the exact legal action keys. If that fails too, it checks when free, calls at 25% pot odds or less, and otherwise folds. A move that takes more than 240 s counts as missing.

## Memory and learning

- After each hand, the memory updater sees only literal action lines, streets reached, shown cards, and numeric match counters. It returns one note per player, one sentence and at most 25 words.
- Notes that mention an unplayed street or fail the length rules are rejected; the previous note stays, while numeric counters still update. Notes are stored in `localStorage` for the current match.
- **Rematch** resets counters and clears per-match notes. **Forget memory** still clears all notes manually.
- **Forget memory** clears all notes.

## Controls

- **Pause / Resume**: stops after the current move finishes.
- **Step**: while paused, plays exactly one move.
- **Speed**: Slow, Normal, Fast, Max. Hand results always pause briefly so you can read them.
- **Rematch**: resets chips and match counters to their starting values, and clears per-match notes.
- **Setup**: change models or turn Demo mode on or off. **Retry** checks local model servers again without reloading the page.

## Files

| File | Role |
| --- | --- |
| `start.bat`, `start.js` | One-click Windows and cross-platform launch |
| `server.js` | Local static server and model API bridge on port 3000 |
| `index.html`, `style.css` | Table, seats, thoughts, setup dialog |
| `js/poker.js` | Cards and best-5-of-7 hand evaluator |
| `js/engine.js` | Match and hand rules |
| `js/ai.js` | Model discovery client, prompts, reply parsing and memory prompt |
| `js/memory.js` | Browser memory and saved setup |
| `js/app.js` | UI, match loop and controls |
| `tests/` | `node --test` checks |

## Tests

```sh
npm test
```

The project has no npm dependencies.
