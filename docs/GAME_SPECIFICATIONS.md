# EduGame Arena — Game Specifications

## 1. Shared Engine Contracts (`src/game-engine/contracts/index.ts`)

All 20 mini-games share common contracts:

- `GameMode`: Union of the 20 registered game IDs.
- `GameConfiguration`: Mode, competition mode (`individual` | `team_battle`), time limit, speed/streak toggles, shuffle flags, max teams, and optional grade level.
- `Question` & `QuestionType`: Supports `multiple_choice`, `true_false`, `short_answer`, `sequence`, `matching`, and `ordering`.
- `RoomStatus`: `draft` | `waiting` | `starting` | `in_progress` | `between_questions` | `completed` | `closed`.
- `GameSession`, `Player`, `Team`, `ScoreEvent`, `GameResult`.

## 2. Deterministic Scoring & Timing

- **Timer (`computeQuestionTimerState`)**: Computes remaining milliseconds from a UTC ISO timestamp (`startedAtIso`) and duration so clients stay synchronized with server timestamps.
- **Scoring (`calculateQuestionScore`)**:
  - Incorrect answers award `0` points and reset streak to `0`.
  - Correct answers award `basePoints` + optional `speedBonus` (up to +50% linearly by remaining time) + optional `streakBonus` (+10% per consecutive streak step, capped at +50%).
  - In live multiplayer (Sprint 3/4), Edge Functions perform authoritative scoring using the same deterministic formula.

## 3. Complete 20-Game Registry (`src/games/registry.ts`)

In Sprint 1, all 20 games are accurately registered as `planned`. Only `quick-quiz` will transition to `playable` when its gameplay implementation lands in Sprint 2.

| #   | ID                  | Name              | Category             | Status (Sprint 1)           |
| --- | ------------------- | ----------------- | -------------------- | --------------------------- |
| 01  | `quick-quiz`        | Quick Quiz        | Quiz & Trivia        | `planned` (Sprint 2 Target) |
| 02  | `true-false`        | True or False     | Quiz & Trivia        | `planned`                   |
| 03  | `word-scramble`     | Word Scramble     | Language & Words     | `planned`                   |
| 04  | `fill-the-gap`      | Fill the Gap      | Language & Words     | `planned`                   |
| 05  | `picture-quiz`      | Picture Quiz      | Visual & Memory      | `planned`                   |
| 06  | `number-sequence`   | Number Sequence   | Math & Logic         | `planned`                   |
| 07  | `memory-match`      | Memory Match      | Visual & Memory      | `planned`                   |
| 08  | `match-it`          | Match It          | Visual & Memory      | `planned`                   |
| 09  | `logic-challenge`   | Logic Challenge   | Math & Logic         | `planned`                   |
| 10  | `word-search`       | Word Search       | Language & Words     | `planned`                   |
| 11  | `fastest-finger`    | Fastest Finger    | Arcade & Cooperative | `planned`                   |
| 12  | `math-rush`         | Math Rush         | Math & Logic         | `planned`                   |
| 13  | `survival-quiz`     | Survival Quiz     | Arcade & Cooperative | `planned`                   |
| 14  | `quiz-racing`       | Quiz Racing       | Arcade & Cooperative | `planned`                   |
| 15  | `boss-battle`       | Boss Battle       | Arcade & Cooperative | `planned`                   |
| 16  | `put-in-order`      | Put in Order      | Math & Logic         | `planned`                   |
| 17  | `map-challenge`     | Map Challenge     | Visual & Memory      | `planned`                   |
| 18  | `draw-and-guess`    | Draw and Guess    | Arcade & Cooperative | `planned`                   |
| 19  | `word-association`  | Word Association  | Language & Words     | `planned`                   |
| 20  | `mystery-challenge` | Mystery Challenge | Quiz & Trivia        | `planned`                   |
