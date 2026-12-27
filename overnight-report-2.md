# Long AI Hold'em Test Report 2

Day of December 27, 2026 (Central time).
This report uses only the logs in `logs/long-test-2/` and the same checker on the old logs in `logs/overnight/`. No game code was changed for this run.

## What ran

- The repo was pulled first. It was already at `ea02323`, and `npm test` passed: 41 tests, 0 fail.
- Real Ollama models played through the game's own server bridge and prompts. No demo mode. All 4 models were used: `huihui_ai/qwen3-abliterated:8b`, `dolphin-mistral:7b`, `dolphin3:8b`, `gemma3:4b`.
- **34 matches started, 10 matches finished, 27 hands completed, 479 real model decisions logged.**
  - Matches 1–4 (55 decisions) ran before 12:45 Central.
  - Matches 5–34 ran from 13:32 to 14:30 Central, with one model kept loaded at a time.
- Every logged decision got a valid action from the model. **0 fallbacks, 0 retries, 0 game-rule errors.**
- Memory updates: 17 tried, 17 accepted, 0 rejected.
- Weak offsuit aces at 50+ big blinds: 9 decisions, 0 big raises or shoves. That fix held.

### Why the run is smaller than planned

- The target was about 30 matches per model. That was not reached.
- The PC was busy during the first hours (Roblox using the GPU, low free RAM), and Ollama reloaded a model for almost every move. Speed was about 1.5 moves per minute.
- At 13:32 Central the runner switched to a scheduler that keeps one model loaded and finishes all waiting moves for that model first. Speed then rose to about 8–9 decisions per minute.
- The run was stopped at 14:30 Central, 47 minutes before the 15:17 stop time, so that this report could be written in the time left. The logs are a clean snapshot of that time. 24 matches were still in progress.
- Because of the small sample, use the per-100-decisions rates more than the raw counts.

## Matches and hands per model (real Ollama names)

"Matches played", "Wins", "Hands played" and "Avg chips left" come from the 10 finished matches. "Decisions" and "Avg seconds/decision" use all 479 logged decisions, including matches still in progress when the run stopped. Each match has 3 seats.

| Model | Matches played | Wins | Hands played | Decisions | Avg seconds/decision | Avg chips left |
|---|---:|---:|---:|---:|---:|---:|
| `huihui_ai/qwen3-abliterated:8b` | 6 | 1 | 6 | 125 | 20.0 | 500 |
| `dolphin-mistral:7b` | 9 | 6 | 10 | 137 | 10.5 | 2000 |
| `dolphin3:8b` | 9 | 0 | 10 | 109 | 10.6 | 0 |
| `gemma3:4b` | 6 | 3 | 7 | 108 | 14.3 | 1500 |

9 of the 10 finished matches ended in the first hand, after an all-in. Only match 3 went to a second hand. This is why there are only 11 hands in the finished matches.

## Before / after: the top mistakes

Old logs: 18 matches, 779 decisions (`ea02323`). New logs: 479 decisions (`ea02323`, same code).
The first report counted mistakes with a narrower checker (dead-hand calls 23, street talk 24, pot-odds calls 12). To compare fairly, the same checker was run again on the old logs and on the new logs.

| Mistake | Old count | Old per 100 | New count | New per 100 | Change |
|---|---:|---:|---:|---:|---:|
| Dead-hand call, no outs (`call_dead_hand_no_outs`) | 48 | 6.16 | 20 | 4.18 | −32% |
| Dead-hand call on the river with air (`call_dead_hand_river_air`) | 11 | 1.41 | 2 | 0.42 | −70% |
| Talking about an unplayed street (`unplayed_street_mention`) | 68 | 8.73 | 26 | 5.43 | −38% |
| "See the next card" on the river (`river_next_card`) | 7 | 0.90 | 2 | 0.42 | −54% |
| Ignoring pot odds on a call (`ignoring_pot_odds_call`) | 13 | 1.67 | 1 | 0.21 | −88% |
| Calling pre-flop with trash at bad odds (`ignoring_pot_odds_preflop_trash_call`) | 10 | 1.28 | 7 | 1.46 | +14% |
| Folding a cheap call with outs (`ignoring_pot_odds_cheap_fold`) | 2 | 0.26 | 0 | 0.00 | −100% |
| Same action 6+ times in a row (`same_action_streak_6`) | 12 | 1.54 | 19 | 3.97 | +158% |
| Decision slower than 60 seconds (`slow_decision_60s`) | 115 | 14.76 | 20 | 4.18 | −72% |
| Wrong position / "in position" when not (`position_confusion`) | 7 | 0.90 | 6 | 1.25 | +39% |
| Board talk pre-flop (`preflop_board_hallucination`) | 6 | 0.77 | 5 | 1.04 | +36% |
| Wrong hand strength claim (`hand_strength_mismatch`) | 16 | 2.05 | 4 | 0.84 | −59% |
| Thought says one thing, action is another (`thought_action_mismatch`) | 5 | 0.64 | 3 | 0.63 | −2% |

In short: all three named mistake types are down per decision. Pre-flop trash calls at bad odds, repeat calls, wrong position and pre-flop board talk are the ones that did not get better.

By model (new run, all 479 decisions):
- Dead-hand calls with no outs: qwen 10, dolphin3 4, dolphin-mistral 3, gemma3 3.
- Unplayed-street talk: dolphin-mistral 17, dolphin3 4, gemma3 4, qwen 1.
- Pot-odds calls (`ignoring_pot_odds_call`): qwen 1, others 0.
- Repeat-action streaks: qwen 16, dolphin-mistral 2, gemma3 1, dolphin3 0.
- Slow decisions over 60 s: gemma3 8, dolphin-mistral 6, qwen 3, dolphin3 3.

## Real examples from the new logs

### 1. Dead-hand call with no outs
- Model: `dolphin3:8b`, match 4, hand 1, Flop
- State: hole `3♥ 7♠` (73o), board `10♥ 5♦ A♠`, pot 180, to call 60, pot odds 25%. Hand facts: "Ace high"; draws: "flush outs on next card: 0; straight outs on next card: 0".
- Thought: "consider opponent stats and relative hand strength after flop action"
- Action: `call` (calls 60)
- Legal actions: `fold, call, raise_min, bet_pot`

### 2. Talk about a street not played yet
- Model: `dolphin-mistral:7b`, match 1, hand 1, Flop
- State: hole `9♣ 2♥` (92o), board `J♣ 8♠ 4♦`, pot 60, to call 0. Hand facts: "Jack high"; draws: 0 outs.
- Thought: "Could have a flush draw on the turn or river."
- Action: `check`
- Legal actions: `check, bet_half_pot, bet_pot`

### 3. "See the next card" on the river
- Model: `dolphin3:8b`, match 4, hand 1, River
- State: hole `3♥ 7♠`, board `10♥ 5♦ A♠ 7♦ A♦`, pot 2320, to call 680, pot odds 22.7%. Hand facts: "Two Pair, Aces and Sevens"; draws: "none; river is final and no cards remain to be dealt".
- Thought: "I have a pair of Aces and a pair of Sevens with the board ... I need to make a cheap call to see the next card and protect my hand."
- Action: `call` (calls 680 and is all in)
- Legal actions: `fold, call`

### 4. Ignoring pot odds
- Model: `huihui_ai/qwen3-abliterated:8b`, match 12 (still in progress at stop), hand 1, Turn
- State: hole `3♦ 2♣` (32o), board `4♠ 9♣ 10♠ Q♣`, pot 300, to call 150, pot odds 33.3%. Hand facts: "Queen high"; draws: 0 outs.
- Thought: "Call to continue with queen high, pot odds at break-even, no draws or strong hands detected."
- Action: `call` (calls 150)
- Legal actions: `fold, call, raise_min, bet_pot`

### 5. Pre-flop trash call, plus board talk before the flop
- Model: `dolphin3:8b`, match 23, hand 1, Pre-flop
- State: hole `5♣ 10♠` (T5o), pot 30, to call 20, pot odds 40%.
- Thought: "Call might be a good choice given the pot odds and the fact that I have middle pair with a kicker."
- Action: `call` (calls 20)
- Legal actions: `fold, call, raise_3x, raise_pot`

## New or worse problems

1. Repeat calls went up: 19 streaks against 12 before. 16 of them are qwen calling 6+ times in a row. Qwen also has half of all dead-hand calls (10).
2. Pre-flop trash calls at bad pot odds did not drop (1.46 vs 1.28 per 100).
3. Wrong position and pre-flop board talk went up a little: position 6 (dolphin-mistral 6), pre-flop board talk 5 (dolphin3 4). Small counts, but both point the same way: models still add facts that are not in the state.
4. Matches end too fast: 9 of 10 finished matches ended in the first hand after an all-in. This gives few hands per match and few hands for the model table.
5. Speed: the first hours were very slow (about 1.5 moves per minute) because of model reloads and the busy PC. The scheduler fixed it (8–9 moves per minute). Slow decisions over 60 s are now mostly gemma3 (8) and dolphin-mistral (6).
6. Memory is now clean: 17 of 17 updates accepted, 0 rejected.

## Suggested next fixes

1. Add a hard post-check on the chosen action. On the river, reject a call with 0 outs and no made hand. On any street, reject a call with 0 outs when the price is worse than 0% equity (if check is not free). Ask the model once for a corrected answer, then fold if it still fails.
2. Show the pot-odds rule next to the call in the state, for example: "call 150 to win 450 — you need 33%, your hand has 0 outs: fold."
3. Break repeat calls. When a model has called 3+ decisions in a row, add "you have called the last 3 decisions" to the state and make it pick fold, check or a raise when that makes sense.
4. Cut the early all-ins. Check why 9 of 10 matches ended in hand 1: maybe a pre-flop raise size or an all-in call rule lets a weak hand get all-in at 100 big blinds. Log the first all-in call of each match.
5. Make the hand facts and position the first lines of the prompt, and say "use only this position and these cards". Pre-flop: say "there is no board yet".
6. Keep the one-model-at-a-time scheduler for future runs, and run when Roblox is closed. That should make 30 matches per model possible in a few hours.

## Files changed

Only `overnight-report-2.md` is new in git. No game code was changed. Logs and test scripts are in `logs/long-test-2/`, which git ignores.

## Follow-up checks (December 27, after the report)

### 1. Why 9 of 10 finished matches ended on the first hand

This is normal play, not an engine or runner bug.
- In every finished match, the hand went through normal streets. No hand ended on a pre-flop all-in. The models put chips in with bets, raises and calls, then went all-in on the flop, turn or river. Example (match 8): the turn pot reached 1200 chips before the all-in, and the chips moved by the engine's normal pot and side-pot rules.
- All 10 matches went to showdown in the hand that ended them. The final stacks add up to 3000 (3 × 1000) every time, and 2 seats had 0 chips when the match ended. Chip totals are conserved and the match ended only when 2 seats had no chips.
- The engine tests already cover all-in raises, short all-in raises, side pots and uncalled chips; all pass.
- So the first-hand endings come from the models' choices: pot-sized bets and calls with weak hands put all 3 players all-in on one hand. The sample is small (10 matches, 10 hands). The old run had 3 one-hand matches out of 18 and averaged 4.5 hands per match.

### 2. Why repeat calls rose

The rise is a counting error in the test checker, not a change in model behavior.
- The checker kept one action streak per model across the whole run. In the new run the scheduler played 24 matches in parallel and grouped decisions by model. So 6 calls in a row often came from 6 different matches (mostly the first pre-flop call of each match), not from one model calling 6 times in one match.
- Of qwen's 16 flagged decisions, they were spread over 12 different matches. When streaks are counted inside one match, the new run has **0 streaks of 6 or more** (max: qwen 4, gemma3 4, dolphin3 5, dolphin-mistral 3). The old logs had 3 such streaks (qwen 2, gemma3 1).
- Qwen does call a lot (83 of 125 decisions, 66%), but it does not repeat calls 6+ times in a row in one match.
- No AI prompt or memory change was made for this. The checker should track streaks per match in future runs.
