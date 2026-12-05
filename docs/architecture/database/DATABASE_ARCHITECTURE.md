# EduGame Arena — PostgreSQL Database Architecture (Migrations 01–11 & Sprint 3C.2 Edge Function Boundary)

> **Status**: Staging Verified (`Sprint 3C.9A`) — **Migrations `01–11`** applied and verified on **`EduGame-Arena-Staging`** (`kpdkjmauvcvjqvhthtcf`, PostgreSQL `17.12`); Sprints `3C.1–3C.6` application features and 6 Edge Functions deployed & verified (`ACTIVE`, `verify_jwt: true`) on Staging; **Production (`scpuprqspcvwwzokdypk`)** has not been linked or modified.

---

## 1. Architectural Objectives & Alignment with Existing Codebase

This design translates EduGame Arena's existing TypeScript domain contracts into a normalized, security-hardened PostgreSQL schema on Supabase:

- **Identity & Auth**: Builds directly on `src/services/supabase/auth.ts` (`signInAnonymously()`), `src/features/auth/guestTeacher.ts` (`GuestTeacherProfile`), and `src/types/index.ts` (`UserRole = 'guest_teacher' | 'guest_player'`).
- **Quiz Authoring & Local Migration**: Aligns with `src/features/quizzes/types.ts`, `src/schemas/quiz.ts`, and `src/services/quizzes/localStorageQuizRepository.ts` (`Quiz`, `Question`, `QuestionOption`, `QuizStatus`).
- **Game Engine & 20-Game Modularity**: Supports all 20 `GameMode` entries in `src/games/registry.ts`, all 6 `QuestionType` variants, `CompetitionMode` (`individual` | `team_battle`), `RoomStatus`, `EnginePhase`, and the canonical scoring specification reflected in `src/game-engine/scoring/index.ts` (`calculateQuestionScore`) and `src/game-engine/timer/index.ts` (`computeQuestionTimerState`).

---

## 2. Core Design Principles

### 2.1 Shared Engine Schema (No Per-Game Tables)

EduGame Arena plans **20 mini-games** (`01 quick-quiz` through `20 mystery-challenge`). Creating 20 separate table sets would cause schema sprawl, fragmented RLS policies, and duplicated leaderboard logic. Instead:

- **`quizzes.game_mode` & `rooms.game_mode`** identify the selected game adapter (`quick-quiz`, `true-false`, `memory-match`, etc.).
- **`quizzes.mode_config` (`jsonb`)** and **`quiz_questions.metadata` (`jsonb`)** hold game-specific configuration (e.g., clue tiers for `mystery-challenge`, grid parameters for `word-search`, or boss HP settings for `boss-battle`).
- **`quiz_questions.question_type`** + **`correct_answer` (`jsonb`)** + **`question_options`** model multiple choice, true/false, short answer, sequence, matching, and ordering uniformly.

### 2.2 Answer-Key Consistency (`quiz_questions.correct_answer` as Canonical Source)

To prevent conflicting correctness flags between `quiz_questions.correct_answer` and `question_options.is_correct`:

1. **`quiz_questions.correct_answer` (`jsonb`) is the single canonical grading source**.
2. **`question_options.is_correct` is a synchronized denormalized mirror** for `multiple_choice` and `true_false` UI rendering. It MUST NOT be edited independently of `correct_answer`.
3. **Server-side enforcement (`save_quiz` RPC + trigger)**:
   - For `multiple_choice`: requires `2..6` options; `correct_answer` MUST be a JSON string equal to **exactly one** child `question_options.id` of that question; `question_options.is_correct` is derived as `(id::text = (correct_answer #>> '{}'))` so exactly one option has `is_correct = true`.
   - For `true_false`: requires **exactly 2** options (`True`, `False`); `correct_answer` MUST equal **exactly one** of those option IDs; `is_correct` is derived identically.
   - For non-choice types (`short_answer`, `sequence`, `matching`, `ordering`): `correct_answer` stores the canonical JSONB grading rule; client-side grading is **never** authoritative.
4. **Session snapshot isolation**: `start_game_session` copies `quiz_questions.correct_answer` directly into `session_question_keys.correct_answer` and strips `is_correct` from `session_questions.public_options`.

### 2.3 Separation of Authored Quizzes, Rooms, and Game Sessions

Three distinct lifecycle boundaries prevent data corruption and cheating:

1. **`quizzes` / `quiz_questions` / `question_options`** — Teacher-authored content. Editable any time by the owner via `save_quiz`.
2. **`rooms` / `room_players` / `teams` / `team_members`** — Live classroom lobby identified by a 6-character `room_code`, managing participant connections, nicknames, and Team Battle squad assignments.
3. **`game_sessions` / `session_questions` / `session_question_keys`** — Immutable execution snapshot created when a host starts a game. Composite foreign key `(room_id, quiz_id) -> rooms(id, quiz_id)` enforces that a session always runs the quiz bound to its room.
4. **Tabel Infrastruktur Tambahan (di luar 14 tabel domain inti)**: **`public.room_creation_idempotency`** (Migration 09) — menyimpan klaim key idempotency `create_room` (`request_fingerprint` SHA-256), retry TTL 24 jam (`expires_at`), dan masa retensi tombstone 7 hari (`retention_until`), dengan RLS aktif dan akses eksklusif `service_role` (nol akses klien).

### 2.4 Row-Level Secret Isolation (Preventing Answer-Key Leaks)

PostgreSQL RLS enforces access at the **row** level, not the column level. Storing `correct_answer` on a player-readable `session_questions` table would allow any authenticated player to query answer keys via the PostgREST API during a live question.

- **`session_questions`** contains ONLY sanitized public data (`prompt`, `public_options` without `is_correct`, `points`, `time_limit_seconds`, `media_url`, `started_at`, `closes_at`).
- **`session_question_keys`** stores `correct_answer` and `explanation` in a separate private table inaccessible to players at the row level.

---

## 3. Persisted vs. Dynamically Calculated Data

| Data Element                                                  | Strategy                                    | Rationale                                                                                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles`, `quizzes`, `quiz_questions`, `question_options`   | **Persisted**                               | Core user and teacher-authored content.                                                                                                                                                  |
| `rooms`, `room_players`, `teams`, `team_members`              | **Persisted**                               | Active lobby membership, reconnection identity, and squad assignments.                                                                                                                   |
| `room_creation_idempotency` _(Infrastructure)_                | **Persisted (Server-Only)**                 | Tracks `create_room` SHA-256 payload fingerprints, 24h retry TTL (`expires_at`), and 7-day tombstone retention (`retention_until`).                                                      |
| `game_sessions`, `session_questions`, `session_question_keys` | **Persisted**                               | Immutable snapshot of the active game and authoritative server timestamps.                                                                                                               |
| `player_answers`, `score_events`                              | **Persisted (Append-Only)**                 | Audit trail of every submission, server-measured response time, and score breakdown (`base + speed + streak`).                                                                           |
| `player_scores`                                               | **Persisted (Server-Maintained Aggregate)** | Fast per-session scoreboard updated atomically inside `submit_answer_tx` (`SELECT ... FOR UPDATE`) to avoid scanning all `score_events` on every leaderboard render.                     |
| **Individual Leaderboard Ranks**                              | **Dynamically Calculated (RPC)**            | `get_session_leaderboard(p_session_id)` computes `DENSE_RANK() OVER (ORDER BY total_score DESC, total_response_time_ms ASC)` so tie-breakers and ranks never go stale.                   |
| **Team Scores & Team Standings**                              | **Dynamically Calculated (RPC)**            | `get_team_standings(p_session_id)` aggregates `player_scores` joined with `team_members` and `teams` (`SUM(total_score)`, `AVG(total_score)`, `COUNT(member)`), eliminating score drift. |
| **Question Remaining Time**                                   | **Dynamically Calculated**                  | Computed from server-persisted `session_questions.started_at` and `time_limit_seconds` (matching `computeQuestionTimerState()`).                                                         |
| **Final Accuracy % & Averages**                               | **Dynamically Calculated**                  | Derived at session completion from `player_scores` and `player_answers`.                                                                                                                 |

---

## 4. Key Lifecycle, Concurrency, Scoring & Retention Strategies

### 4.1 Room Code Uniqueness, Collision Handling & Rematch Allocation

- **Alphabet & Cardinality**: `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (matches `src/utils/roomCode.ts`). Contains **32 characters** (`24` unambiguous letters excluding `I` and `O` + `8` unambiguous digits excluding `0` and `1`), yielding **`32^6 = 1,073,741,824`** (`2^30`) possible 6-character codes.
- **Active Uniqueness Constraint**: Enforced via partial unique index `rooms_active_code_uidx ON rooms (room_code) WHERE status NOT IN ('completed', 'closed')`.
- **Rematch Code Regeneration (Preventing Duplicate Active Codes)**:
  - Because `completed` rooms release their former `room_code` for reuse by new rooms, reactivating a `completed` room with its old `room_code` could collide with another active room that reused that code.
  - **V1 Rule**: Every rematch (`start_game_session` or `prepare_rematch_lobby` invoked on a `'completed'` room) MUST **generate a brand-new `room_code`** unique across all active rooms and update `rooms.room_code` + `rooms.status` **in the same PostgreSQL transaction**.
- **Transactional Code Allocation & Collision Handling**:
  - Both `create_room` and rematch activation allocate candidates using server-side cryptographic randomness and execute an `INSERT` / `UPDATE` inside a PostgreSQL subtransaction (`BEGIN ... EXCEPTION WHEN unique_violation`) against `rooms_active_code_uidx`.
  - If a concurrent transaction claims the same code first, the subtransaction catches SQLSTATE `23505` (`unique_violation`) and retries up to **10 attempts** with fresh random codes. If all 10 attempts collide, the transaction rolls back cleanly and returns retryable error `room_code_allocation_failed` without activating the room.
- **Unambiguous `join_room_by_code` Resolution**:
  - `join_room_by_code` (`service_role` RPC) queries `WHERE room_code = v_normalized_code AND status NOT IN ('completed', 'closed')` and immediately acquires `rooms FOR UPDATE`. Because `rooms_active_code_uidx` permits at most one active row per code, resolution is strictly `0` or `1` row (never ambiguous). It then locks `room_players (room_id, auth_user_id) FOR UPDATE` and routes deterministically across `kicked` (`42501`), `reconnect` (`left_at IS NULL`, allowed even if `is_locked = true` or mid-game), `rejoin` (`left_at IS NOT NULL`, requiring `status = 'waiting'`, `is_locked = false`, and `< max_players`), or `fresh` join (`status = 'waiting'`, `is_locked = false`, `< max_players`).

### 4.2 Room & Session Lifecycle State-Transition Matrix

Authoritative split (preserving `RoomStatus` and `EnginePhase` without extra states):

- **`rooms.status`** governs **lobby admission, room availability, room codes, and room closure** (`waiting` -> `starting` -> `in_progress` <-> `between_questions` -> `completed` -> `closed`; `'draft'` is reserved/unused in live rooms).
- **`game_sessions.phase`** governs **in-game round execution** (`lobby` -> `countdown` -> `question_active` -> `question_review` <-> `leaderboard` -> `finished`; `'idle'` is client-only pre-room state).

| Operation (Host-Only Server Action)     | Precondition (`rooms.status` / `game_sessions.phase`)                                                                                                             | Resulting `rooms.status` & `room_code`                       | Resulting `game_sessions.phase`               | Scope Updated                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------ |
| `create_room`                           | Valid owned quiz (`>= 1` question)                                                                                                                                | `'waiting'`, new unique `room_code`                          | _(No session yet)_                            | `rooms` (+ `teams` if `team_battle`)                               |
| `prepare_rematch_lobby`                 | `rooms.status = 'completed'` & all sessions `'finished'`                                                                                                          | `'waiting'`, **new unique `room_code`**, `is_locked = false` | _(No new session until start)_                | `rooms` (reuses `room_players` & `teams`)                          |
| `start_game_session` _(initial)_        | `rooms.status = 'waiting'` & no active session                                                                                                                    | `'starting'`, keeps active `room_code`                       | New row: `'countdown'`                        | Both `rooms` and new `game_sessions`                               |
| `start_game_session` _(direct rematch)_ | `rooms.status = 'completed'` & all sessions `'finished'`                                                                                                          | `'starting'`, **new unique `room_code`**                     | New row: `'countdown'`                        | Both `rooms` and new `game_sessions`                               |
| `advance_question`                      | `rooms.status IN ('starting', 'between_questions')` & `phase IN ('countdown', 'question_review', 'leaderboard')` & `current_question_index + 1 < total_questions` | `'in_progress'`                                              | `'question_active'`                           | Both `rooms` and `game_sessions` + `session_questions`             |
| `reveal_question_review`                | `rooms.status = 'in_progress'` & `phase = 'question_active'`                                                                                                      | `'between_questions'`                                        | `'question_review'`                           | Both `rooms` and `game_sessions` + `session_questions.revealed_at` |
| `show_leaderboard`                      | `rooms.status = 'between_questions'` & `phase = 'question_review'`                                                                                                | `'between_questions'`                                        | `'leaderboard'`                               | `game_sessions` only (`rooms.status` stays `'between_questions'`)  |
| `complete_game_session`                 | `phase IN ('question_review', 'leaderboard')` (or host early-end from `'question_active'`)                                                                        | `'completed'`                                                | `'finished'` (`ended_at = clock_timestamp()`) | Both `rooms` and `game_sessions`                                   |
| `close_room`                            | `rooms.status <> 'closed'`                                                                                                                                        | `'closed'` (`closed_at = clock_timestamp()`)                 | Active session (if any) -> `'finished'`       | Both `rooms` and active `game_sessions`                            |

- **Rematch Transition & Channel Migration**: On rematch from `'completed'`, the Edge Function broadcasts `room:rematch_started` (with `newRoomCode`, `sessionId`, `phase`) on the **previous** channel `room:<OLD_CODE>` so connected clients navigate smoothly to the new room code / active session, while `room:<NEW_CODE>` carries the new session exclusively.
- **Forbidden Transitions**:
  - Reactivating a `'completed'` room without allocating a new unique `room_code`.
  - Reopening a `'finished'` `game_sessions` row back to `'question_active'` or `'countdown'`.
  - Any state transition on a `'closed'` room.
  - Advancing past `total_questions - 1`.
  - Any player-initiated lifecycle transition.

### 4.3 Global Lock Hierarchy, Deadlock Prevention & Idempotency

To eliminate AB-BA deadlocks across concurrent room, session, player, and account operations, every multi-row transaction MUST acquire locks strictly in this **Global Lock Order (Outer -> Inner)**, ordering multiple rows within the same table by **`id ASC`**:

1. `profiles`
2. `quizzes` (`ORDER BY id ASC`)
3. `rooms` (`ORDER BY id ASC`)
4. `game_sessions` (`ORDER BY id ASC`)
5. `session_questions` / `session_question_keys` (`ORDER BY id ASC`)
6. `room_players` (`ORDER BY id ASC`)
7. `teams` / `player_scores` (`ORDER BY id ASC` / `ORDER BY (session_id, room_player_id) ASC`)
8. `team_members` (`ORDER BY id ASC`)

| Operation                                | Exact Lock Acquisition Sequence                                                                                                                                                                                                                           | Concurrency & Deadlock Guarantee                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `submit_answer` (`submit_answer_tx`)     | `game_sessions` (`FOR SHARE`) -> `room_players` (`FOR SHARE`) -> `player_scores` (`FOR UPDATE`)                                                                                                                                                           | Different students run concurrently (`FOR SHARE`); same student serializes on `player_scores` (`FOR UPDATE`). Follows global order `4 -> 6 -> 7`.                                                                                                                                                              |
| `reveal_question_review`                 | `rooms` (`FOR UPDATE`) -> `game_sessions` (`FOR UPDATE`) -> `session_questions` (`FOR UPDATE`)                                                                                                                                                            | Blocks until in-flight `submit_answer` `FOR SHARE` transactions commit, then moves `phase` to `'question_review'`. Follows `3 -> 4 -> 5`.                                                                                                                                                                      |
| `advance_question`                       | `rooms` (`FOR UPDATE`) -> `game_sessions` (`FOR UPDATE`) -> `session_questions` (`FOR UPDATE`)                                                                                                                                                            | Same order `3 -> 4 -> 5` as `reveal_question_review` and `close_room`; zero lock inversion.                                                                                                                                                                                                                    |
| `complete_game_session`                  | `rooms` (`FOR UPDATE`) -> `game_sessions` (`FOR UPDATE`)                                                                                                                                                                                                  | Follows `3 -> 4`; cannot deadlock with `close_room` or `reveal_question_review`.                                                                                                                                                                                                                               |
| `close_room`                             | `rooms` (`FOR UPDATE`) -> `game_sessions` (`FOR UPDATE`)                                                                                                                                                                                                  | Follows `3 -> 4`; safely terminates active session if present.                                                                                                                                                                                                                                                 |
| `start_game_session`                     | `rooms` (`FOR UPDATE`) -> inserts `game_sessions` -> reads `quiz_questions`/`question_options` -> inserts `session_questions` + `player_scores`                                                                                                           | Serializes concurrent start/rematch clicks on `rooms FOR UPDATE`; second request observes `'starting'` and returns `409 session_already_starting`.                                                                                                                                                             |
| `prepare_rematch_lobby`                  | `profiles` (`FOR KEY SHARE`) -> `rooms` (`FOR UPDATE`) -> `game_sessions` (`ORDER BY id ASC FOR SHARE`) -> updates `rooms`                                                                                                                                | Follows `1 -> 3 -> 4`; serializes against concurrent rematch/start/close without blocking concurrent readers of `game_sessions`.                                                                                                                                                                               |
| `assign_team`                            | `profiles` (`FOR KEY SHARE`) -> `rooms` (`FOR SHARE`) -> `room_players` (`FOR SHARE`) -> `teams` (`FOR SHARE`) -> `team_members` (`ON CONFLICT (room_id, room_player_id) DO UPDATE`)                                                                      | Follows `1 -> 3 -> 6 -> 7 -> 8`; requires `competition_mode = 'team_battle'` and `rooms.status = 'waiting'` (does not inspect `is_locked`).                                                                                                                                                                    |
| `anonymize_and_prepare_account_deletion` | `profiles` (`FOR UPDATE`) -> `quizzes` (`ORDER BY id ASC`, `FOR NO KEY UPDATE` on referenced / `FOR UPDATE` on deleted drafts) -> `rooms` (`FOR UPDATE`, `id ASC`) -> `game_sessions` (`FOR UPDATE`, `id ASC`) -> `room_players` (`FOR UPDATE`, `id ASC`) | Strictly follows `1 -> 2 -> 3 -> 4 -> 6` with deterministic `ORDER BY id ASC`. Using `FOR NO KEY UPDATE` for archived `quizzes` avoids blocking implicit FK `FOR KEY SHARE` checks from `rooms` / `game_sessions`; bounded retry (up to 3 attempts on SQLSTATE `40P01`) handles serialization retries cleanly. |

**Implicit Foreign-Key Row Lock Audit (`FOR KEY SHARE` vs Explicit Locks)**:

- **References to `profiles(id)`**: `INSERT` or FK updates on `quizzes`, `rooms`, `game_sessions`, and `room_players` implicitly take `FOR KEY SHARE` on `profiles(id)` (`1`). Because account deletion locks/deletes `1. profiles` **first**, child locks (`2`, `3`, `4`, `6`) never invert back to `1`.
- **References to `quizzes(id)`**: `create_room` (`2. quizzes FOR SHARE` -> `3. rooms`) and `start_game_session` (`INSERT INTO game_sessions` taking implicit `FOR KEY SHARE` on `quizzes(id)`) are compatible with `FOR NO KEY UPDATE` on archived `quizzes` in `fn_prepare_profile_deletion()` / `anonymize_and_prepare_account_deletion`; only unreferenced quizzes (0 `rooms` and 0 `game_sessions`) are hard-deleted.
- **References in `player_answers` & `score_events`**: `INSERT INTO player_answers` takes implicit `FOR KEY SHARE` on `4. game_sessions`, `5. session_questions`, and `6. room_players`, while `submit_answer_tx` already holds `4. game_sessions FOR SHARE` and `6. room_players FOR SHARE` (preventing concurrent `reveal_question_review` / `close_room` `FOR UPDATE` on `4`). `INSERT INTO score_events` also takes implicit `FOR KEY SHARE` on `teams(id, room_id)` when `team_id IS NOT NULL`; team deletions (`BEFORE DELETE` trigger `fn_clear_score_event_team_ref()`) only execute when rooms are not actively accepting answers or under host `3. rooms` serialization.
- **`session_questions.source_question_id` (`ON DELETE SET NULL`)**: Deleting a `quiz_questions` row (`2`) implicitly nulls matching `session_questions.source_question_id` (`5`), flowing strictly forward (`2 -> 5`) in the Global Lock Order.

**Operation Idempotency**:

- `submit_answer`: `ON CONFLICT (session_question_id, room_player_id) DO NOTHING`; returns existing submission receipt (`alreadySubmitted: true`) without re-scoring.
- `join_room_by_code`: locks `rooms FOR UPDATE` -> `room_players (room_id, auth_user_id) FOR UPDATE` and routes via explicit branching (`kicked` -> reject `42501`; `left_at IS NULL` -> `reconnect` idempotently; `left_at IS NOT NULL` -> `rejoin` via `UPDATE` on the existing row; `NOT FOUND` -> `fresh` `INSERT` backed by `room_players_room_auth_uidx`).
- `create_room`: atomic PK claim via `INSERT INTO room_creation_idempotency ... ON CONFLICT (idempotency_key) DO NOTHING`, followed by post-lock-wait `v_decision_now` / `v_actual_claim_at` evaluation and 24h retry replay / 7d tombstone enforcement.
- `assign_team`: `ON CONFLICT (room_id, room_player_id) DO UPDATE`.
- `import_local_quizzes`: `ON CONFLICT (owner_auth_id, legacy_local_id) DO NOTHING`.
- `complete_game_session` & `close_room`: Return current finalized state cleanly if already `'finished'` / `'closed'`.

### 4.4 Authoritative Submission Receipt Timestamp, Grace Window & Server Scoring

PostgreSQL's `now()` / `transaction_timestamp()` return transaction start time, NOT actual receipt time if a transaction waited on a lock. Therefore, `submit_answer_tx` enforces this exact deterministic sequence:

1. **Acquire Locks First**: Acquire `game_sessions` (`FOR SHARE`), `room_players` (`FOR SHARE`), and `player_scores` (`FOR UPDATE`).
2. **Validate Phase After Lock**: Re-check `game_sessions.phase = 'question_active'` and `session_questions.id` equals the active `current_question_index` **after** acquiring `game_sessions` `FOR SHARE`. If `reveal_question_review` committed while waiting, `phase` is `'question_review'` and the submission is deterministically rejected (`round_closed`).
3. **Check Idempotency**: If `player_answers` already contains `(session_question_id, room_player_id)`, return the existing receipt (`alreadySubmitted: true`) immediately.
4. **Capture Single Authoritative Timestamp**: Capture **`v_received_at := clock_timestamp()`** **after** locks are held and phase is validated. Never use `now()` or client timestamps as the receipt time.
5. **Enforce Deadline & 500ms Grace Window**:
   - Reject (`deadline_expired`) when **`v_received_at > session_questions.closes_at + interval '500 milliseconds'`**.
6. **Compute & Clamp Response Time Using `v_received_at`**:
   - `raw_response_ms := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_received_at - session_questions.started_at)) * 1000)::int)`.
   - `time_limit_ms := session_questions.time_limit_seconds * 1000`.
   - `clamped_response_ms := LEAST(raw_response_ms, time_limit_ms)`. Submissions in the 500ms grace window clamp to `time_limit_ms` (`speed_bonus = 0`, never negative).
   - Store `player_answers.submitted_at = v_received_at` and `response_time_ms = clamped_response_ms`.
7. **Server-Authoritative Scoring Specification & Parity**:
   - **No client grading**: The browser **never** determines authoritative correctness, `base_points`, `speed_bonus`, `streak_bonus`, `total_points_awarded`, or leaderboard rank.
   - **SQL execution**: `submit_answer_tx` (PostgreSQL `SECURITY DEFINER` RPC) cannot import TypeScript browser code (`calculateQuestionScore()` in `src/game-engine/scoring/index.ts`), so it implements the **exact canonical scoring specification** in PL/pgSQL inside the ACID transaction:
     - Incorrect: `base_points = 0`, `speed_bonus = 0`, `streak_bonus = 0`, `total_points_awarded = 0`, `next_streak = 0`.
     - Correct:
       - `safe_base := GREATEST(0, question.points)`
       - `speed_bonus := CASE WHEN enable_speed_bonus THEN ROUND(safe_base * 0.5 * ((time_limit_ms - clamped_response_ms)::numeric / time_limit_ms))::int ELSE 0 END`
       - `next_streak := GREATEST(0, current_streak) + 1`
       - `streak_bonus := CASE WHEN enable_streak_bonus THEN ROUND(safe_base * (LEAST(GREATEST(0, next_streak - 1), 5) * 0.1))::int ELSE 0 END`
       - `total_points_awarded := safe_base + speed_bonus + streak_bonus`
   - **Scoring Parity Testing**: Both TypeScript (`calculateQuestionScore` for UI preview) and PL/pgSQL (`submit_answer_tx` for authoritative grading) are verified against a shared golden test-vector suite covering: incorrect answers (`streak -> 0`), `0ms` max speed bonus, mid-round responses, 500ms grace-window clamping (`speed_bonus = 0`), streak cap at `+50%` (`streak >= 6`), disabled speed/streak toggles, and `.5` half-up rounding cases (where JS `Math.round` and PG `ROUND(numeric, 0)` agree for all values `>= 0`).
8. **Atomic Persistence**: Inside the same transaction, `INSERT INTO player_answers`, `INSERT INTO score_events`, and `UPDATE player_scores` (`total_score`, `current_streak`, `max_streak`, `correct_count`, `answered_count`, `total_response_time_ms`).

### 4.5 Player Reconnection Strategy

1. Every Guest Player authenticates via Supabase Anonymous Auth, retaining `auth.uid()` in the browser session.
2. `room_players` enforces `UNIQUE (room_id, auth_user_id) WHERE auth_user_id IS NOT NULL`.
3. On reload or network drop, `join_room_by_code` (invoked server-side via Edge Function with `service_role`) matches `(room_id, p_actor_auth_id)` after locking `rooms FOR UPDATE -> room_players FOR UPDATE`, restores the player's `room_player_id`, `team_members` row, `player_scores`, and any `player_answers` already recorded, and resets `connection_status = 'active'` and `last_seen_at = clock_timestamp()`.
4. While connected, clients refresh liveness via `heartbeat_room_player(p_room_id)` (`authenticated` ONLY), which updates `last_seen_at = clock_timestamp()`, `is_connected = true`, and `connection_status = 'active'`.

### 4.6 Account Deletion, Anonymization & Historical Retention Procedure

To guarantee that `CHECK (host_auth_id IS NOT NULL OR status = 'closed')`, `CHECK (host_auth_id IS NOT NULL OR phase = 'finished')`, and `ON DELETE RESTRICT` on `quizzes` (from **both** `rooms.quiz_id` and `game_sessions.quiz_id`) **never** fail when an account expires or is deleted, and historical results are preserved:

- **Atomic Procedure (`anonymize_and_prepare_account_deletion(p_auth_user_id uuid)`)** (`service_role` ONLY) — invoked explicitly by backend/Edge Function account deletion workflows **and** backed by a **`BEFORE DELETE` trigger on `profiles`** (`fn_prepare_profile_deletion`) via shared idempotent helper `fn_anonymize_profile_data(uuid)`:
  1. **Lock Profile & Freeze Account**: `SELECT 1 FROM profiles WHERE id = p_auth_user_id FOR UPDATE` inside the `40P01` retry subtransaction, then stamp `deletion_pending_at = COALESCE(deletion_pending_at, v_now)` so subsequent user RPCs reject new mutations even if `auth.admin.deleteUser()` fails or retries.
  2. **Lock & Close Owned Rooms**: `SELECT 1 FROM rooms WHERE host_auth_id = p_auth_user_id ORDER BY id ASC FOR UPDATE`; close active rooms (`status = 'closed'`, `closed_at = COALESCE(closed_at, clock_timestamp())`, `updated_at = clock_timestamp()`).
  3. **Lock & Finish Active Sessions**: `SELECT id FROM game_sessions WHERE host_auth_id = p_auth_user_id AND phase <> 'finished' ORDER BY id ASC FOR UPDATE`; set `phase = 'finished'`, `ended_at = COALESCE(ended_at, clock_timestamp())`, `updated_at = clock_timestamp()`.
  4. **Handle Owned Quizzes Safely Across ALL FK References**:
     - Lock owned quizzes (`ORDER BY id ASC FOR UPDATE`).
     - **Hard-delete ONLY unreferenced quizzes**: delete a quiz `q` ONLY when `NOT EXISTS (SELECT 1 FROM rooms r WHERE r.quiz_id = q.id)` **AND** `NOT EXISTS (SELECT 1 FROM game_sessions gs WHERE gs.quiz_id = q.id)`. A quiz referenced by _any_ room (even an unplayed or closed room with zero sessions) MUST NOT be hard-deleted.
     - **Soft-delete & anonymize referenced quizzes**: for any quiz referenced by `rooms` or `game_sessions`, update `deleted_at = COALESCE(deleted_at, clock_timestamp())`, `status = 'archived'`, `owner_auth_id = NULL`.
  5. **Nullify Host & Player Auth References**:
     - `UPDATE rooms SET host_auth_id = NULL WHERE host_auth_id = p_auth_user_id` (valid because step 2 set `status = 'closed'`).
     - `UPDATE game_sessions SET host_auth_id = NULL WHERE host_auth_id = p_auth_user_id` (valid because step 3 set `phase = 'finished'`).
     - `UPDATE room_players SET auth_user_id = NULL, is_connected = false, connection_status = 'disconnected' WHERE auth_user_id = p_auth_user_id` (preserves `nickname`, `player_answers`, `player_scores`, and `score_events` for historical standings).
  6. **Delete Identity**: Delete `profiles` / `auth.users` cleanly with zero FK or CHECK violations across all 14 tables.
- **Anonymous Guest Retention**: Scheduled cleanup (e.g., `pg_cron` in a later sprint) deletes expired inactive anonymous `auth.users` (e.g., > 30 days) — triggering `fn_prepare_profile_deletion` automatically — and purges old `closed` rooms (> 30 days) when long-term retention is no longer needed.

### 4.7 Atomic Question & Option Reordering

- `quiz_questions` (`UNIQUE (quiz_id, order_index)`) and `question_options` (`UNIQUE (question_id, order_index)`) declare their order unique constraints as **`DEFERRABLE INITIALLY DEFERRED`**.
- Reordering and multi-question edits execute atomically inside `save_quiz` RPC, preventing transient unique constraint errors when swapping indices (`0 <-> 1`).

### 4.8 Sprint 2 `localStorage` Migration Strategy

- Sprint 2 stores drafts in `localStorage` under `edugame_arena_quizzes_v1` with `gt_<uuid>` teacher IDs and `quiz_<uuid>` IDs (`src/services/quizzes/localStorageQuizRepository.ts`).
- `profiles.legacy_guest_teacher_id` and `quizzes.legacy_local_id` enable idempotent import via `import_local_quizzes` once a Guest Teacher obtains an anonymous `auth.uid()`, enforcing `UNIQUE (owner_auth_id, legacy_local_id) WHERE legacy_local_id IS NOT NULL` to prevent duplicate imports.

### 4.9 Solo Assignments & Edge Function Security Boundary (Migration 11 + Sprint 3C.2)

- **Tables & Enum (`Migration 11`)**: Adds `public.assignment_status` (`'active' | 'closed' | 'archived'`), `public.quiz_assignments` (`8`-character `assignment_code` from the 32-char unambiguous alphabet), and `public.quiz_assignment_attempts` (backed by isolated `rooms`, `game_sessions`, `session_questions`, `session_question_keys`, `room_players`, `player_scores`, `player_answers`, and `score_events` snapshots).
- **Read vs. Mutation Trust Boundary**:
  - **Authenticated Read-Only Client RPCs (`EXECUTE` -> `authenticated`):** `open_quiz_assignment(p_assignment_code)`, `get_solo_attempt_state(p_attempt_id)`, and `get_assignment_results(p_assignment_id)` run directly with the caller's JWT via `auth.uid()`, enforcing active-profile checks, owner checks, and zero answer-key exposure (`question_active` omits keys/scores).
  - **Server-Only Mutation RPCs (`EXECUTE` -> `service_role` ONLY):** `create_quiz_assignment`, `update_assignment_status`, `start_assignment_attempt`, `submit_solo_answer`, `advance_solo_question`, and `complete_solo_attempt` revoke `PUBLIC`, `anon`, and `authenticated` access completely.
- **Hardened Edge Function Pipeline (`supabase/functions/`)**:
  1. Rejects non-`POST` requests (`405`), handles CORS preflight (`OPTIONS`), and requires a `Bearer` JWT (`401` if missing).
  2. Verifies the token server-side with a user-scoped client (`userClient.auth.getUser()`), returning HTTP `401` on invalid or expired sessions.
  3. Rejects spoofed client actor identity fields (`actorAuthId`, `p_actor_auth_id`, `teacherAuthId`, `studentAuthId`) with HTTP `403 actor_mismatch` and validates request parameters before invoking PostgreSQL.
  4. Invokes the target `service_role` RPC using a separate privileged client reading `SUPABASE_SERVICE_ROLE_KEY` exclusively from Edge Function environment secrets, passing `p_actor_auth_id := verifiedUser.id`.
  5. Maps PostgreSQL error tokens (`42501`, `P0002`, `P0001`, `22023`) into sanitized HTTP error payloads (`403`, `404`, `409`, `422`, `400`, `503`) without exposing secrets or raw internals. Frontend service (`src/services/assignments/assignmentService.ts`) never receives service-role keys and never silently retries non-idempotent mutations.

---

## 5. Staging Verification Record & Production Preflight (`Sprint 3C.7–3C.9A`)

- **Staging Environment (`kpdkjmauvcvjqvhthtcf` / `EduGame-Arena-Staging`)**:
  - **Deployed Edge Functions (`ACTIVE`, `version: 1`, `verify_jwt: true`)**: `create-quiz-assignment`, `update-assignment-status`, `start-assignment-attempt`, `submit-solo-answer`, `advance-solo-question`, `complete-solo-attempt`.
  - **Auth & CORS**: `external.anonymous_users = true` on Staging; `EDUGAME_ALLOWED_ORIGINS` set to `http://localhost:5173`.
  - **Live 3-Session API/RPC Integration (`PASS` — 14/14 scenarios)**: Verified isolated `Teacher`, `Student`, and `Unauthorized` sessions across quiz creation, assignment code creation, student discovery, single-player solo start, mid-game Teacher `in_progress` score masking, reload/resume state RPC (`get_solo_attempt_state`), attempt completion, Teacher final results, actor spoofing rejection (`403`), cross-user isolation (`42501`/`403`), direct client service-RPC blocking (`42501`), and `closed` assignment rejection (`409 assignment_closed`).
- **Manual Browser Verification Status in Microsoft Edge (`PARTIAL — Solo & Teacher Flows Verified`)**:
  - **PASS (Confirmed Manually in Microsoft Edge)**:
    - Teacher quiz creation and assignment creation.
    - Student independent solo gameplay (single participant).
    - Teacher Results displays `in_progress` attempts while Student is playing, and keeps Student activity visible when playing again.
    - Student `F5` browser refresh/resume restores gameplay correctly.
    - Student completion and final scorecard work correctly.
    - Teacher can view completed Student results.
    - Closed assignments reject new Student attempts.
  - **NOT VERIFIED IN BROWSER UI**:
    - Unauthorized cross-user UI flows (`Profile C` browser check remains unverified in browser UI; cross-user `42501`/`403` enforcement verified via live 3-session API/RPC integration and Vitest handler tests).
- **Post-Cleanup Staging Verification (`Sprint 3C.9F–3C.12`)**:
  - **Hardened Logical Backup (`Sprint 3C.9F`)**: Validated in an isolated `PostgreSQL 17.12` environment (`kpdkjmauvcvjqvhthtcf-2026-12-05T00-17-43Z`; `30/30` `auth.users` + `323/323` `public` rows restored atomically with `0` skipped `INSERT`s, exact PK/FK/JSONB parity, and platform exception `rls_auto_enable()`). Logical application-data recovery is verified; **full Supabase disaster recovery** (Auth passwords/tokens/sessions, `storage`, `realtime`, `vault`, Edge secrets, and GoTrue JWT issuance) remains **NOT VERIFIED** — see [PRODUCTION_DEPLOYMENT_RUNBOOK.md](../../PRODUCTION_DEPLOYMENT_RUNBOOK.md#L152-L198).
  - **Approved Tier 1 Cleanup (`Sprint 3C.11`)**: Executed atomically in a single Staging transaction (`7` `game_sessions`, `7` `rooms`, `9` `quiz_assignments`, `9` `quizzes`, `25` `auth.users` deleted directly; cascading cleanly to `15` `session_questions`, `15` `session_question_keys`, `9` `player_answers`, `7` `player_scores`, `9` `score_events`, `7` `quiz_assignment_attempts`, `7` `room_players`, `19` `quiz_questions`, `46` `question_options`, and `24` `profiles`).
  - **Retained Staging Baseline (`0` FK Orphans)**: Preserved Tier 2 manual browser fixtures (`PPLK9DEY`, `ACH2PNYB`), Migration 11 concurrency baseline (`MGM6SR5R`, `TDUPEN2U`), and 2 ambiguous pre-existing anonymous accounts (`4115330a-...`, `dedc448e-...`) — leaving `5` `auth.users`, `3` `profiles`, `4` `quizzes`, `10` `quiz_questions`, `30` `question_options`, `4` `quiz_assignments`, `6` `quiz_assignment_attempts`, `6` `rooms`, `6` `room_players`, `6` `game_sessions`, `15` `session_questions`, `15` `session_question_keys`, `11` `player_answers`, `6` `player_scores`, and `11` `score_events`.
  - **Post-Cleanup Non-Destructive Smoke Test (`Sprint 3C.12`)**: Verified all 6 retained attempt ownership tuples, Teacher `PPLK9DEY`/`ACH2PNYB` `get_assignment_results`, Student `open_quiz_assignment`/`get_solo_attempt_state`, RLS/privilege denials (`42501`/`0` rows), Edge gateway unauthenticated `401`, and `0` remaining Tier 1 UUIDs.
- **Production Baseline (`scpuprqspcvwwzokdypk` / `edugame-arena`)**:
  - Read-only CLI inspection confirms `"linked": false`, **zero** deployed Edge Functions (`[]`), and no `EDUGAME_ALLOWED_ORIGINS` secret configured. Production remains **undeployed and untouched**; see [PRODUCTION_DEPLOYMENT_RUNBOOK.md](../../PRODUCTION_DEPLOYMENT_RUNBOOK.md) for preflight, Migration `01–11` compatibility checks, Auth policy gate, origin setup, smoke checks, backup scope, and rollback procedures.
