# Overnight AI Hold'em Test Report

Night of December 26–27, 2026 (Central time).
This report uses only the logs left in `logs/overnight/` and the git history. Nothing was re-run to write it.

## What ran

- Real Ollama models played through the game's own server bridge and prompts. No demo mode.
- Total: **18 matches**, **82 hands**, **779 model decisions**.
- 2 matches (5 hands, 63 decisions) ran on commit `22b5478` ("baseline") to see the starting behavior.
- 16 matches (77 hands, 716 decisions) ran on commit `2338911` ("post-fix"), after the game-code fixes below.
- Every decision got a valid action from the model. **0 fallbacks, 0 retries, 0 game-rule errors.**
- Memory updates: 64 tried, 63 accepted, 1 rejected (too long or mentioned an unplayed street).
- Average time per decision is not known for the whole run beyond the logged totals; the slowest model was `huihui_ai/qwen3-abliterated:8b` at about 66 seconds per decision, with 107 of its 211 decisions taking over 60 seconds. The other models averaged about 22–24 seconds per decision.
- The 8-hour run did not finish writing this report, and the exact wall-clock stop time is not in the logs beyond the last timestamp (about 06:46 Central).

## Matches and hands per model (real Ollama names)

"Matches" is how many matches the model sat in (not wins). Each match has 3 seats, so the seat counts add up to more than 18.

| Model | Matches played | Wins | Hands played | Decisions | Avg seconds/decision | Avg chips left |
|---|---:|---:|---:|---:|---:|---:|
| `huihui_ai/qwen3-abliterated:8b` | 14 | 6 | 48 | 211 | 66.4 | 1266 |
| `dolphin-mistral:7b` | 14 | 3 | 56 | 212 | 22.1 | 643 |
| `dolphin3:8b` | 15 | 6 | 56 | 181 | 24.2 | 1200 |
| `gemma3:4b` | 11 | 3 | 42 | 175 | 24.1 | 844 |

Note: `gemma3:4b` was in Ollama on the PC and was used in the lineups. The two Dolphin models the task named are `dolphin3:8b` and `dolphin-mistral:7b`.

## Top recurring mistakes

Counts cover the whole night (baseline + post-fix). Each example is from the post-fix run (`2338911`), so these are still happening.

### 1. Calling with a dead hand that has no outs — 23 times (22 after fixes)
The model calls a bet with a hand that cannot win and has no draw.

- Model: `gemma3:4b`, match 3, hand 1, Flop
- State sent: hole `8♣ A♦` (A8o), board `10♠ 3♥ 6♦`; pot 360, to call 180, pot odds 33.3%, stack 940. Hand facts: "Ace high", draws: "flush outs on next card: 0; straight outs on next card: 0". History: pre-flop raise to 60, calls; flop opponent bets 180.
- Thought: "I have Ace high with an open nut draw. My opponent bet the pot, and I can call to see the next card at pot odds of 33.3%"
- Action chosen: `call` (calls 180)
- Legal actions offered: `fold, call, raise_min, bet_pot`

### 2. Talking about streets not played yet — 24 times (all after fixes)
Mostly 22 "see the next card / turn / river" phrases used too early; 2 were real mentions of an unplayed street. Also 13 times the model called with pure air on the river ("call_dead_hand_river_air"), reading a promise of a next card that does not exist.

- Model: `gemma3:4b`, match 3, hand 2, Flop
- State sent: hole `4♠ 6♣` (64o), board `4♥ 9♥ Q♦`, pot 40, to call 0, pot odds 0%, stack 1550. Hand facts: "Pair of Fours", 2 cards remaining, 0 outs.
- Thought: "I have a pair of fours and the board is relatively dry. I will check to see what my opponent does on the turn."
- Action chosen: `check`
- Legal actions offered: `check, bet_half_pot, bet_pot`

River example of calling dead air (`dolphin-mistral:7b`, match 3, hand 3, Turn seen as river air): hole `4♣ J♥`, board `9♠ 10♣ 3♣ 2♠`, "Jack high", 0 outs, pot 225, to call 75, pot odds 25%. Thought: "Can make a small profit by calling. Opponent is likely to bet if they missed the flop or have a made hand." Action: `call`. Legal: `fold, call, raise_min, bet_pot`.

### 3. Ignoring pot odds when calling — 12 times (all after fixes)
Calling when the price is worse than the chance to win.

- Model: `gemma3:4b`, match 3, hand 1, Flop
- State sent: hole `8♣ A♦` (A8o), board `10♠ 3♥ 6♦`, pot 360, to call 180, pot odds 33.3%, estimated draw equity 0%, outs 0, made hand "Ace high".
- Thought: "I have Ace high with an open nut draw. My opponent bet the pot, and I can call to see the next card at pot odds of 33.3%"
- Action chosen: `call` (calls 180)
- Legal actions offered: `fold, call, raise_min, bet_pot`

Close behind: calling pre-flop with trash hands at bad pot odds — 9 times (8 after fixes). Example (`dolphin-mistral:7b`, match 3, hand 1, Pre-flop): hole `8♥ 4♦` (84o), pot 90, to call 50, pot odds 35.7%, stack 990. Thought: "We have 84o from the SB, and dolphin3 8b raised to 60. Given 35.7% pot odds, calling seems like a reasonable option as we can try to draw to a better hand post-flop." Action: `call`. Legal: `fold, call, raise_3x, raise_pot`.

### 4. Repeating the same action — 9 times (7 after fixes)
Mostly `huihui_ai/qwen3-abliterated:8b` calling 6+ times in a row (7 streaks), plus 1 for `dolphin-mistral:7b` and 1 for `gemma3:4b`. Also 6 exact repeated thoughts, all in the baseline run.

- Model: `huihui_ai/qwen3-abliterated:8b`, match 6, hand 1, Turn
- State sent: hole `10♦ A♣`, board `10♣ 5♦ 3♦ 6♦`, pot 225, to call 75, pot odds 25%, stack 950. Hand facts: "Pair of Tens". History shows it already called pre-flop, flop and turn.
- Thought: "Call to stay in with strong made hand (pair of tens) and favorable pot odds (25%)"
- Action chosen: `call` (calls 75)
- Legal actions offered: `fold, call, raise_min, bet_pot`

### 5. Shoving or raising big with weak hands at deep stacks — 0 times
Checked for weak offsuit aces (A2o–A9o) at 50+ big blinds: 7 decisions had such a hand; none made a big raise or shove. That fix held all night.

### 6. Smaller mistakes
- Wrong position / "in position" when not — 5 times (all after fixes). Example (`dolphin-mistral:7b`, match 4, hand 5, Flop): thought says "I'm in position ... I can afford to make a semi-bluff raise" and picks `bet_pot` (raises to 750) with King high (`2♠ 5♣` on `3♣ 6♣ K♠`). Legal: `fold, call, raise_min, bet_pot`.
- Talking about the board or hand it does not have — 4 pre-flop "board pair" mentions, 3 hole-card mix-ups, 3 hand-strength mistakes, 3 thought/action mismatches. Example (`dolphin3:8b`, match 8, hand 1, Pre-flop): hole `9♥ 8♦`, board `[]`. Thought: "I should call because of the potential for a straight draw and the board pairs are not strong." Action: `call`. Legal: `fold, call, raise_3x, raise_pot`.
- Folding a cheap call with real outs — 2 times (1 after fixes). Example (`dolphin-mistral:7b`, match 15, hand 1, Turn, short stack): hole `6♣ 2♠` on `J♥ 7♥ K♥ 2♥`, Pair of Twos, 9 flush outs, pot odds 10%, to call 300, stack 300. Thought: "Dolphin-mistral 7b has the nuts ... Calling is a break-even call (10% equity)." Action: `fold`. Legal: `fold, call`.
- Claiming a flush or straight that is not there — 4 times (in the final analysis; not a separate flag count in the log totals). Example (`huihui_ai/qwen3-abliterated:8b`, match 4, hand 1, River): hole `9♣ 4♠`, board `2♣ Q♠ K♠ 10♠ 3♥`, made hand "King high". Thought: "The player has a flush (King high) with a strong hand...". Action: `call`.

## Game-code bugs fixed during the run

All game changes are in commit `2338911` ("Ground decision state, fix short-stack pot odds, and stop prompt leakage"):
- `js/ai.js`
  - Short-stack all-in calls: pot odds now count only chips the player can actually win (side pots that cannot be won are left out). This fixes wrong pot odds for short stacks.
  - No duplicate `call` / `all_in` choice when a call puts the player all in; a clear `all_in` option is offered at 1 big blind or less.
  - Prompt leakage removed: the model no longer sees hints about the next card or next street, or a weak-ace rule when it does not hold a weak ace. Before fixes: 5 leaked "check to see the next card" hints and 2 leaked weak-ace hints; after fixes: 0 of each.
  - Decision state now includes street history, hole-card type (like A8o), board-pair warning ("shared_board_hand"), check outcomes ("check_closes_street", "check_ends_hand"), `is_last_to_act`, and "river is final" wording.
  - Weak offsuit aces at 50+ big blinds get a scoped rule: prefer calling or small pots over big raises or shoves.
- `tests/ai.test.mjs`
  - Added 2 tests for the new decision state and the short-stack pot odds fix. `npm test` passes: 41 tests, 0 fail.

Earlier commit `22b5478` (made before the overnight loop) also grounded decisions and added the blind schedule; it was the baseline the night started from.

No changes were made to the table look or the Rematch / Forget memory buttons.

## Suggested next fixes

1. Stop "see the next card" on the river and early streets. The prompt now says the river is final, but models still say "call to see the next card" (13 river calls with air, 24 street mentions). Add a hard post-check on the chosen action: if the river is the current street and the model picks a call with 0 outs and a low hand, reject or ask once for a corrected answer, or at least warn in the log.
2. Make pot odds concrete. The block gives `pot_odds_pct` and outs, but models still call with 0 outs at 33% odds. Put the needed equity next to the call, for example "call 180 to win 540 — you need 33%, your hand has 0 outs: fold", or add a short rule: "0 outs and no made hand = fold unless check is free."
3. Stop repeats. When a model has called 3+ times in a row, add a note to the state ("you have called the last 3 decisions") so it does not fall into a call loop. Add a simple repeat-action check for the same action key across streets.
4. Cut Qwen's slow decisions. `huihui_ai/qwen3-abliterated:8b` averaged 66 seconds per decision and 107 decisions took over 60 seconds. Lower the thinking budget or add a timeout if it is too slow.
5. Reduce hand reading errors. Models invent board pairs pre-flop, mix up their hole cards, and claim flushes/straights they do not have. Make the hand facts first line in the prompt say "if you say a made hand, use only this text: ...", and log a strike when the thought names a card that is not in hole_cards or board_cards.
6. Fix memory note rejection drift. 1 of 64 memory updates was rejected for length or an unplayed street mention. Keep memory notes one short sentence and keep the validator message clear.
