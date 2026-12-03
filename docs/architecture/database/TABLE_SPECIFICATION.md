# EduGame Arena — Table-by-Table Specification (Sprint 3B.2B-3 Baseline)

> **Status**: Implementation Baseline — **Migration 01–09** telah diterapkan dan diverifikasi pada **EduGame Arena Staging** (`PostgreSQL 17.12`), mencakup 14 tabel domain inti (Migration 01–07), kolom `profiles.deletion_pending_at` (Migration 08), dan 1 tabel infrastruktur tambahan `public.room_creation_idempotency` (Migration 09). RLS policies dijadwalkan pada **Sprint 3B.2C**; database **Main/Production** belum disentuh maupun diubah.
>
> **Implementation Deviation Notes**:
>
> - **Closed-domain PostgreSQL `ENUM` types**: Closed-domain columns documented below as `text` + `CHECK (...)` (`profiles.last_role_hint`, `quizzes.grade_level` / `game_mode` / `default_competition_mode` / `status`, `quiz_questions.question_type`, `rooms.game_mode` / `competition_mode` / `status`, `room_players.connection_status`, `teams.color`, `game_sessions.game_mode` / `competition_mode` / `phase`, and `session_questions.question_type`) are implemented in PostgreSQL as native `ENUM` types (`public.user_role_hint`, `public.grade_level`, `public.game_mode`, `public.competition_mode`, `public.quiz_status`, `public.question_type`, `public.room_status`, `public.player_connection_status`, `public.team_color`, `public.engine_phase`). Extending these domains (for example, adding a new `game_mode`) requires `ALTER TYPE public.<enum_name> ADD VALUE '...'` in a forward migration.
> - **`score_events.team_id` deletion behavior**: The composite FK `(team_id, room_id) -> public.teams(id, room_id)` uses `NO ACTION` combined with `BEFORE DELETE ON public.teams` trigger `public.fn_clear_score_event_team_ref()`, which sets `score_events.team_id = NULL` (keeping `room_id` intact) instead of PostgreSQL 15+ column-level `ON DELETE SET NULL (team_id)`.

---

## Domain A: Identity & Profiles

### 1. `profiles`

Maps every Supabase `auth.users` identity (primarily Anonymous Auth guests) to an application profile. A `BEFORE DELETE` trigger (`fn_prepare_profile_deletion`) closes owned rooms, finishes active sessions, purges quizzes unreferenced by `rooms` or `game_sessions`, archives/anonymizes referenced quizzes, and nullifies historical ownership/membership FKs before deletion completes.

| Column                    | Data Type     | Nullable | Default          | Constraints                                                      | Purpose                                                                                        |
| ------------------------- | ------------- | -------- | ---------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `id`                      | `uuid`        | No       | —                | `PK`, `FK -> auth.users(id) ON DELETE CASCADE`                   | Stable Supabase Auth user identifier (`auth.uid()`).                                           |
| `is_anonymous`            | `boolean`     | No       | `true`           | `NOT NULL`                                                       | Mirrors whether the identity originated from Anonymous Auth.                                   |
| `last_role_hint`          | `text`        | No       | `'guest_player'` | `CHECK (last_role_hint IN ('guest_teacher', 'guest_player'))`    | UI preference only; **never** grants authorization.                                            |
| `display_name`            | `text`        | No       | `'Guest'`        | `CHECK (char_length(trim(display_name)) BETWEEN 2 AND 32)`       | Default display label for teacher/player flows.                                                |
| `avatar_emoji`            | `text`        | Yes      | `'🎓'`           | `CHECK (avatar_emoji IS NULL OR char_length(avatar_emoji) <= 8)` | Playful visual avatar badge.                                                                   |
| `legacy_guest_teacher_id` | `text`        | Yes      | `NULL`           | `UNIQUE`                                                         | Maps Sprint 2 `localStorage` `gt_<uuid>` ID during import.                                     |
| `deletion_pending_at`     | `timestamptz` | Yes      | `NULL`           | `Nullable` (server-managed only via `service_role` RPC)          | Set atomically during account deletion prep; blocks new user RPC activity until auth deletion. |
| `created_at`              | `timestamptz` | No       | `now()`          | `NOT NULL`                                                       | Creation timestamp (UTC).                                                                      |
| `updated_at`              | `timestamptz` | No       | `now()`          | `NOT NULL`                                                       | Last profile update timestamp (UTC).                                                           |

---

## Domain B: Quiz Management

### 2. `quizzes`

Stores teacher-authored educational quizzes and template configurations.

| Column                     | Data Type     | Nullable | Default             | Constraints                                                                                                     | Purpose                                                                                                               |
| -------------------------- | ------------- | -------- | ------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `id`                       | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                                            | Unique quiz identifier.                                                                                               |
| `owner_auth_id`            | `uuid`        | Yes      | —                   | `FK -> profiles(id) ON DELETE SET NULL`, `INDEX`, `CHECK (owner_auth_id IS NOT NULL OR deleted_at IS NOT NULL)` | Authoritative owner (`auth.uid()`); nullable only after account deletion/archival to preserve historical session FKs. |
| `legacy_local_id`          | `text`        | Yes      | `NULL`              | `UNIQUE (owner_auth_id, legacy_local_id) WHERE legacy_local_id IS NOT NULL`                                     | Idempotency key for Sprint 2 `localStorage` draft import.                                                             |
| `title`                    | `text`        | No       | —                   | `CHECK (char_length(trim(title)) BETWEEN 3 AND 120)`                                                            | Quiz title (matches `quizDraftInputSchema`).                                                                          |
| `description`              | `text`        | No       | `''`                | `CHECK (char_length(description) <= 500)`                                                                       | Optional learning goal / summary.                                                                                     |
| `subject`                  | `text`        | No       | —                   | `CHECK (char_length(trim(subject)) BETWEEN 2 AND 60)`                                                           | Subject label (e.g., Mathematics, Science).                                                                           |
| `grade_level`              | `text`        | No       | —                   | `CHECK (grade_level IN ('elementary', 'junior_high', 'senior_high'))`                                           | Target school level.                                                                                                  |
| `game_mode`                | `text`        | No       | `'quick-quiz'`      | `CHECK (game_mode IN (<20 registered GameMode IDs>))`                                                           | Selected mini-game adapter ID from `GAME_REGISTRY`.                                                                   |
| `default_competition_mode` | `text`        | No       | `'individual'`      | `CHECK (default_competition_mode IN ('individual', 'team_battle'))`                                             | Default competition format when launching a room.                                                                     |
| `status`                   | `text`        | No       | `'draft'`           | `CHECK (status IN ('draft', 'ready', 'archived'))`                                                              | Publication/readiness status.                                                                                         |
| `mode_config`              | `jsonb`       | No       | `'{}'::jsonb`       | `NOT NULL`                                                                                                      | Extensible per-game adapter settings for all 20 games.                                                                |
| `deleted_at`               | `timestamptz` | Yes      | `NULL`              | `INDEX` (partial `WHERE deleted_at IS NULL`)                                                                    | Soft-delete timestamp preserving historical session FKs.                                                              |
| `created_at`               | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                      | Creation timestamp (UTC).                                                                                             |
| `updated_at`               | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                      | Last edit timestamp (UTC).                                                                                            |

### 3. `quiz_questions`

Ordered questions belonging to a quiz across V1 and future mini-game types.

| Column               | Data Type     | Nullable | Default             | Constraints                                                                                                      | Purpose                                                                                                |
| -------------------- | ------------- | -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`                 | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                                             | Unique question identifier.                                                                            |
| `quiz_id`            | `uuid`        | No       | —                   | `FK -> quizzes(id) ON DELETE CASCADE`, `INDEX`                                                                   | Parent quiz reference.                                                                                 |
| `order_index`        | `integer`     | No       | —                   | `CHECK (order_index >= 0)`, `UNIQUE (quiz_id, order_index) DEFERRABLE INITIALLY DEFERRED`                        | Atomic-reorderable question sequence.                                                                  |
| `question_type`      | `text`        | No       | `'multiple_choice'` | `CHECK (question_type IN ('multiple_choice', 'true_false', 'short_answer', 'sequence', 'matching', 'ordering'))` | Supports all `QuestionType` contracts.                                                                 |
| `prompt`             | `text`        | No       | —                   | `CHECK (char_length(trim(prompt)) BETWEEN 3 AND 300)`                                                            | Question prompt text.                                                                                  |
| `correct_answer`     | `jsonb`       | No       | —                   | `NOT NULL`                                                                                                       | **Canonical grading source** (single option UUID string for MC/T&F; structured JSONB for other types). |
| `explanation`        | `text`        | Yes      | `NULL`              | `CHECK (explanation IS NULL OR char_length(explanation) <= 400)`                                                 | Optional post-question educational feedback.                                                           |
| `points`             | `integer`     | No       | `1000`              | `CHECK (points BETWEEN 100 AND 5000)`                                                                            | Base points for this question.                                                                         |
| `time_limit_seconds` | `integer`     | No       | `20`                | `CHECK (time_limit_seconds BETWEEN 5 AND 120)`                                                                   | Countdown duration in seconds.                                                                         |
| `media_url`          | `text`        | Yes      | `NULL`              | `CHECK (media_url IS NULL OR media_url ~ '^https?://')`                                                          | Optional image/diagram URL (for Picture Quiz, etc.).                                                   |
| `metadata`           | `jsonb`       | No       | `'{}'::jsonb`       | `NOT NULL`                                                                                                       | Adapter-specific data (clues, coordinates, grid words).                                                |
| `created_at`         | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                       | Creation timestamp (UTC).                                                                              |
| `updated_at`         | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                       | Last edit timestamp (UTC).                                                                             |

### 4. `question_options`

Normalized selectable options for multiple-choice, true/false, matching, or ordering questions.

| Column            | Data Type     | Nullable | Default             | Constraints                                                                                   | Purpose                                                                                                           |
| ----------------- | ------------- | -------- | ------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`              | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                          | Stable option identifier referenced by `quiz_questions.correct_answer`.                                           |
| `question_id`     | `uuid`        | No       | —                   | `FK -> quiz_questions(id) ON DELETE CASCADE`, `INDEX`                                         | Parent question reference.                                                                                        |
| `order_index`     | `integer`     | No       | —                   | `CHECK (order_index >= 0)`, `UNIQUE (question_id, order_index) DEFERRABLE INITIALLY DEFERRED` | Atomic-reorderable display ordering inside the question.                                                          |
| `label`           | `text`        | No       | —                   | `CHECK (char_length(trim(label)) BETWEEN 1 AND 160)`                                          | Visible choice text.                                                                                              |
| `is_correct`      | `boolean`     | No       | `false`             | `NOT NULL`                                                                                    | Synchronized UI mirror of `quiz_questions.correct_answer` (never edited independently, never exposed to players). |
| `option_metadata` | `jsonb`       | No       | `'{}'::jsonb`       | `NOT NULL`                                                                                    | Adapter-specific option payload (e.g., match pair group).                                                         |
| `created_at`      | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                    | Creation timestamp (UTC).                                                                                         |
| `updated_at`      | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                    | Last edit timestamp (UTC).                                                                                        |

**Server Validation Rules (`save_quiz` RPC + Deferrable Trigger)**:

- `multiple_choice`: `2..6` child options; `correct_answer` must be a JSON string matching **exactly one** child `question_options.id`; `question_options.is_correct` is synchronized to `(id::text = correct_answer #>> '{}')`.
- `true_false`: **exactly 2** child options; `correct_answer` must match **exactly one** of them; `is_correct` is synchronized identically.
- `short_answer`, `sequence`, `matching`, `ordering`: `correct_answer` validated per game adapter schema; `question_options` count constrained by type (`>= 2` for `matching`/`ordering`, `0` or more for `short_answer`/`sequence`).

---

## Domain C: Multiplayer Rooms

### 5. `rooms`

Represents a live classroom lobby hosted by a teacher and joined via 6-character code. Rematches regenerate `room_code` transactionally before reactivating the room.

| Column             | Data Type     | Nullable | Default             | Constraints                                                                                                                                          | Purpose                                                                                                                                             |
| ------------------ | ------------- | -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, quiz_id)`                                                                                                                         | Unique room identifier + composite key ensuring session quiz consistency.                                                                           |
| `room_code`        | `text`        | No       | —                   | `CHECK (room_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$')`, `PARTIAL UNIQUE rooms_active_code_uidx WHERE status NOT IN ('completed', 'closed')` | 6-char lobby code from 32-char unambiguous alphabet (`32^6 = 1,073,741,824` combinations). Regenerated atomically on rematch.                       |
| `quiz_id`          | `uuid`        | No       | —                   | `FK -> quizzes(id) ON DELETE RESTRICT`, `INDEX`                                                                                                      | Quiz template being hosted.                                                                                                                         |
| `host_auth_id`     | `uuid`        | Yes      | —                   | `FK -> profiles(id) ON DELETE SET NULL`, `INDEX`, `CHECK (host_auth_id IS NOT NULL OR status = 'closed')`                                            | Authoritative host (`auth.uid()`); nullified only after `status = 'closed'` via `anonymize_and_prepare_account_deletion` / `BEFORE DELETE` trigger. |
| `game_mode`        | `text`        | No       | —                   | `CHECK (game_mode IN (<20 registered GameMode IDs>))`                                                                                                | Active mini-game mode for the room.                                                                                                                 |
| `competition_mode` | `text`        | No       | `'individual'`      | `CHECK (competition_mode IN ('individual', 'team_battle'))`                                                                                          | Individual vs Team Battle mode.                                                                                                                     |
| `status`           | `text`        | No       | `'waiting'`         | `CHECK (status IN ('draft', 'waiting', 'starting', 'in_progress', 'between_questions', 'completed', 'closed'))`                                      | Room lifecycle status (`RoomStatus`).                                                                                                               |
| `settings`         | `jsonb`       | No       | —                   | `NOT NULL`                                                                                                                                           | Serialized `GameConfiguration` (`enableSpeedBonus`, `enableStreakBonus`, etc.).                                                                     |
| `is_locked`        | `boolean`     | No       | `false`             | `NOT NULL`                                                                                                                                           | Prevents new players from joining once locked by host.                                                                                              |
| `max_players`      | `integer`     | No       | `60`                | `CHECK (max_players BETWEEN 2 AND 200)`                                                                                                              | Classroom capacity guard.                                                                                                                           |
| `created_at`       | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                           | Room creation timestamp (UTC).                                                                                                                      |
| `updated_at`       | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                           | Last room state change timestamp (UTC).                                                                                                             |
| `closed_at`        | `timestamptz` | Yes      | `NULL`              | —                                                                                                                                                    | Timestamp when room closed/expired.                                                                                                                 |

### 6. `room_players`

Tracks every student participant admitted into a room and supports seamless reconnection.

| Column              | Data Type     | Nullable | Default             | Constraints                                                                                                                                        | Purpose                                                                                             |
| ------------------- | ------------- | -------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, room_id)`                                                                                                                       | Room participant ID + composite FK target for same-room integrity.                                  |
| `room_id`           | `uuid`        | No       | —                   | `FK -> rooms(id) ON DELETE CASCADE`, `INDEX`                                                                                                       | Target room.                                                                                        |
| `auth_user_id`      | `uuid`        | Yes      | —                   | `FK -> profiles(id) ON DELETE SET NULL`, `PARTIAL UNIQUE (room_id, auth_user_id) WHERE auth_user_id IS NOT NULL`                                   | Binds anonymous `auth.uid()` for reconnects; nullable if expired anonymous profile is purged later. |
| `nickname`          | `text`        | No       | —                   | `CHECK (nickname ~ '^[a-zA-Z0-9 _-]{2,20}$')`, `PARTIAL UNIQUE (room_id, lower(nickname)) WHERE left_at IS NULL AND connection_status <> 'kicked'` | Classroom display name (matches `nicknameSchema`).                                                  |
| `avatar_emoji`      | `text`        | No       | `'🚀'`              | `CHECK (char_length(avatar_emoji) <= 8)`                                                                                                           | Player avatar icon.                                                                                 |
| `is_connected`      | `boolean`     | No       | `true`              | `NOT NULL`                                                                                                                                         | Live connection indicator mirrored from presence/heartbeat.                                         |
| `connection_status` | `text`        | No       | `'active'`          | `CHECK (connection_status IN ('active', 'reconnecting', 'disconnected', 'kicked'))`                                                                | Tracks graceful disconnect vs host removal.                                                         |
| `last_seen_at`      | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                         | Last heartbeat/activity timestamp.                                                                  |
| `joined_at`         | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                         | First join timestamp.                                                                               |
| `left_at`           | `timestamptz` | Yes      | `NULL`              | —                                                                                                                                                  | Timestamp if player voluntarily left or was removed.                                                |

---

## Domain E: Team Mode

### 7. `teams`

Defines up to 4 colored squads inside a Team Battle room.

| Column       | Data Type     | Nullable | Default             | Constraints                                                                         | Purpose                                                        |
| ------------ | ------------- | -------- | ------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `id`         | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, room_id)`                                                        | Team identifier + composite FK target for same-room integrity. |
| `room_id`    | `uuid`        | No       | —                   | `FK -> rooms(id) ON DELETE CASCADE`, `INDEX`                                        | Parent room.                                                   |
| `name`       | `text`        | No       | —                   | `CHECK (char_length(trim(name)) BETWEEN 2 AND 32)`                                  | Display name (e.g., Purple Rockets).                           |
| `color`      | `text`        | No       | —                   | `CHECK (color IN ('purple', 'blue', 'yellow', 'coral'))`, `UNIQUE (room_id, color)` | Brand palette lane (`Team['color']`).                          |
| `slot_index` | `integer`     | No       | —                   | `CHECK (slot_index BETWEEN 0 AND 3)`, `UNIQUE (room_id, slot_index)`                | Deterministic team slot order.                                 |
| `created_at` | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                          | Creation timestamp.                                            |

### 8. `team_members`

Maps a room participant to at most one team inside the **same** room.

| Column           | Data Type     | Nullable | Default             | Constraints                                                                                                       | Purpose                                                         |
| ---------------- | ------------- | -------- | ------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `id`             | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                                              | Membership record ID.                                           |
| `team_id`        | `uuid`        | No       | —                   | `FK (team_id, room_id) -> teams(id, room_id) ON DELETE CASCADE`, `INDEX`                                          | Assigned team (enforced same `room_id`).                        |
| `room_id`        | `uuid`        | No       | —                   | `FK -> rooms(id) ON DELETE CASCADE`                                                                               | Room scope binding team and player together.                    |
| `room_player_id` | `uuid`        | No       | —                   | `FK (room_player_id, room_id) -> room_players(id, room_id) ON DELETE CASCADE`, `UNIQUE (room_id, room_player_id)` | Enforces same `room_id` and at most 1 team per player per room. |
| `assigned_at`    | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                        | Assignment timestamp.                                           |

---

## Domain D: Game Sessions, Answers, Scores & Leaderboard

### 9. `game_sessions`

Represents a single executed game run inside a room, locked to the room's quiz via composite FK.

| Column                   | Data Type     | Nullable | Default             | Constraints                                                                                                        | Purpose                                                                                                                                          |
| ------------------------ | ------------- | -------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                     | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, room_id)`                                                                                       | Session identifier (`/game/:sessionId`, `/results/:sessionId`) + composite FK target.                                                            |
| `room_id`                | `uuid`        | No       | —                   | `FK (room_id, quiz_id) -> rooms(id, quiz_id) ON DELETE CASCADE`, `INDEX`                                           | Parent room + enforces `game_sessions.quiz_id = rooms.quiz_id`.                                                                                  |
| `quiz_id`                | `uuid`        | No       | —                   | `FK -> quizzes(id) ON DELETE RESTRICT`                                                                             | Source quiz reference.                                                                                                                           |
| `host_auth_id`           | `uuid`        | Yes      | —                   | `FK -> profiles(id) ON DELETE SET NULL`, `INDEX`, `CHECK (host_auth_id IS NOT NULL OR phase = 'finished')`         | Host authority (`auth.uid()`); nullified only after `phase = 'finished'` via `anonymize_and_prepare_account_deletion` / `BEFORE DELETE` trigger. |
| `game_mode`              | `text`        | No       | —                   | `CHECK (game_mode IN (<20 registered GameMode IDs>))`                                                              | Active game engine adapter.                                                                                                                      |
| `competition_mode`       | `text`        | No       | —                   | `CHECK (competition_mode IN ('individual', 'team_battle'))`                                                        | Mode locked for this session.                                                                                                                    |
| `phase`                  | `text`        | No       | `'lobby'`           | `CHECK (phase IN ('idle', 'lobby', 'countdown', 'question_active', 'question_review', 'leaderboard', 'finished'))` | Authoritative `EnginePhase`.                                                                                                                     |
| `current_question_index` | `integer`     | No       | `-1`                | `CHECK (current_question_index >= -1)`                                                                             | Zero-based active question cursor (`-1` before Q1).                                                                                              |
| `total_questions`        | `integer`     | No       | —                   | `CHECK (total_questions > 0)`                                                                                      | Snapshot count of session questions.                                                                                                             |
| `question_started_at`    | `timestamptz` | Yes      | `NULL`              | —                                                                                                                  | Server UTC start time for active question timer sync.                                                                                            |
| `question_closes_at`     | `timestamptz` | Yes      | `NULL`              | —                                                                                                                  | Server UTC deadline for accepting answers.                                                                                                       |
| `config_snapshot`        | `jsonb`       | No       | —                   | `NOT NULL`                                                                                                         | Immutable copy of `GameConfiguration`.                                                                                                           |
| `started_at`             | `timestamptz` | Yes      | `NULL`              | —                                                                                                                  | Game start timestamp.                                                                                                                            |
| `ended_at`               | `timestamptz` | Yes      | `NULL`              | —                                                                                                                  | Session completion timestamp.                                                                                                                    |
| `created_at`             | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                         | Creation timestamp.                                                                                                                              |
| `updated_at`             | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                         | Last phase update timestamp.                                                                                                                     |

### 10. `session_questions`

Frozen, **player-safe** snapshot of each question in a game session (contains **no answer keys**).

| Column               | Data Type     | Nullable | Default             | Constraints                                                                 | Purpose                                                               |
| -------------------- | ------------- | -------- | ------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `id`                 | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, session_id)`                                             | Session question identifier + composite FK target.                    |
| `session_id`         | `uuid`        | No       | —                   | `FK -> game_sessions(id) ON DELETE CASCADE`, `INDEX`                        | Parent session.                                                       |
| `source_question_id` | `uuid`        | Yes      | `NULL`              | `FK -> quiz_questions(id) ON DELETE SET NULL`                               | Provenance link to source question.                                   |
| `order_index`        | `integer`     | No       | —                   | `CHECK (order_index >= 0)`, `UNIQUE (session_id, order_index)`              | Shuffled or original runtime order.                                   |
| `question_type`      | `text`        | No       | —                   | `NOT NULL`                                                                  | Snapshot question type.                                               |
| `prompt`             | `text`        | No       | —                   | `NOT NULL`                                                                  | Question prompt shown to players.                                     |
| `public_options`     | `jsonb`       | No       | —                   | `NOT NULL`                                                                  | Array of `{ id, label, option_metadata }` with `is_correct` stripped. |
| `points`             | `integer`     | No       | —                   | `CHECK (points BETWEEN 100 AND 5000)`                                       | Base points for this round.                                           |
| `time_limit_seconds` | `integer`     | No       | —                   | `CHECK (time_limit_seconds BETWEEN 5 AND 120)`                              | Round duration.                                                       |
| `media_url`          | `text`        | Yes      | `NULL`              | —                                                                           | Optional media asset URL.                                             |
| `metadata`           | `jsonb`       | No       | `'{}'::jsonb`       | `NOT NULL`                                                                  | Sanitized adapter-specific display metadata.                          |
| `started_at`         | `timestamptz` | Yes      | `NULL`              | —                                                                           | Exact UTC start timestamp for this question.                          |
| `closes_at`          | `timestamptz` | Yes      | `NULL`              | `CHECK (closes_at IS NULL OR started_at IS NULL OR closes_at > started_at)` | Exact UTC deadline (`started_at + time_limit_seconds`).               |
| `revealed_at`        | `timestamptz` | Yes      | `NULL`              | —                                                                           | Set when round enters `question_review`.                              |

### 11. `session_question_keys`

Private answer-key table isolated from player RLS queries during active rounds.

| Column                | Data Type | Nullable | Default | Constraints                                           | Purpose                                                           |
| --------------------- | --------- | -------- | ------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| `session_question_id` | `uuid`    | No       | —       | `PK`, `FK -> session_questions(id) ON DELETE CASCADE` | 1:1 link to `session_questions`.                                  |
| `correct_answer`      | `jsonb`   | No       | —       | `NOT NULL`                                            | Canonical answer key copied from `quiz_questions.correct_answer`. |
| `explanation`         | `text`    | Yes      | `NULL`  | —                                                     | Post-answer explanation released only on `question_review`.       |

### 12. `player_answers`

Stores each participant's single submitted answer per question with full cross-entity composite FK integrity.

| Column                | Data Type     | Nullable | Default             | Constraints                                                                                                                   | Purpose                                                                                   |
| --------------------- | ------------- | -------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `id`                  | `uuid`        | No       | `gen_random_uuid()` | `PK`, `UNIQUE (id, session_id, session_question_id, room_player_id)`                                                          | Answer submission ID + composite FK target for `score_events`.                            |
| `session_id`          | `uuid`        | No       | —                   | `FK (session_id, room_id) -> game_sessions(id, room_id) ON DELETE CASCADE`, `INDEX`                                           | Binds answer session to room.                                                             |
| `room_id`             | `uuid`        | No       | —                   | `NOT NULL`                                                                                                                    | Denormalized room key enforcing same-room integrity across session and player.            |
| `session_question_id` | `uuid`        | No       | —                   | `FK (session_question_id, session_id) -> session_questions(id, session_id) ON DELETE CASCADE`, `INDEX`                        | Enforces question belongs to `session_id`.                                                |
| `room_player_id`      | `uuid`        | No       | —                   | `FK (room_player_id, room_id) -> room_players(id, room_id) ON DELETE CASCADE`, `UNIQUE (session_question_id, room_player_id)` | Enforces player belongs to `room_id` and max 1 answer per question.                       |
| `submitted_answer`    | `jsonb`       | No       | —                   | `NOT NULL`                                                                                                                    | Player's submitted option ID / answer payload.                                            |
| `is_correct`          | `boolean`     | No       | —                   | `NOT NULL`                                                                                                                    | Server-evaluated correctness.                                                             |
| `response_time_ms`    | `integer`     | No       | —                   | `CHECK (response_time_ms >= 0)`                                                                                               | Server-measured clamped elapsed time (`0..time_limit_ms`).                                |
| `submitted_at`        | `timestamptz` | No       | —                   | `NOT NULL`                                                                                                                    | Authoritative server receipt (`v_received_at := clock_timestamp()` captured after locks). |

### 13. `player_scores`

Authoritative per-session player scoreboard maintained exclusively by server-side functions.

| Column                   | Data Type     | Nullable | Default             | Constraints                                                                                                                                    | Purpose                                                |
| ------------------------ | ------------- | -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `id`                     | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                                                                           | Scoreboard row ID.                                     |
| `session_id`             | `uuid`        | No       | —                   | `FK (session_id, room_id) -> game_sessions(id, room_id) ON DELETE CASCADE`, `INDEX (session_id, total_score DESC, total_response_time_ms ASC)` | Binds score to room + accelerates leaderboard queries. |
| `room_id`                | `uuid`        | No       | —                   | `NOT NULL`                                                                                                                                     | Room scope key ensuring same-room player integrity.    |
| `room_player_id`         | `uuid`        | No       | —                   | `FK (room_player_id, room_id) -> room_players(id, room_id) ON DELETE CASCADE`, `UNIQUE (session_id, room_player_id)`                           | One scoreboard row per player per session.             |
| `total_score`            | `integer`     | No       | `0`                 | `CHECK (total_score >= 0)`                                                                                                                     | Cumulative awarded points.                             |
| `current_streak`         | `integer`     | No       | `0`                 | `CHECK (current_streak >= 0 AND current_streak <= max_streak)`                                                                                 | Current consecutive correct streak.                    |
| `max_streak`             | `integer`     | No       | `0`                 | `CHECK (max_streak >= 0)`                                                                                                                      | Best streak achieved in the session.                   |
| `correct_count`          | `integer`     | No       | `0`                 | `CHECK (correct_count >= 0 AND correct_count <= answered_count)`                                                                               | Total correct answers (`<= answered_count`).           |
| `answered_count`         | `integer`     | No       | `0`                 | `CHECK (answered_count >= 0)`                                                                                                                  | Total questions answered.                              |
| `total_response_time_ms` | `bigint`      | No       | `0`                 | `CHECK (total_response_time_ms >= 0)`                                                                                                          | Tie-breaker sum of response times.                     |
| `updated_at`             | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                     | Last score update timestamp.                           |

### 14. `score_events`

Immutable audit ledger of every scoring calculation (`ScoreEvent` contract) with component and relational consistency checks.

| Column                 | Data Type     | Nullable | Default             | Constraints                                                                                                                                                                                    | Purpose                                                                                   |
| ---------------------- | ------------- | -------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `id`                   | `uuid`        | No       | `gen_random_uuid()` | `PK`                                                                                                                                                                                           | Audit event ID.                                                                           |
| `session_id`           | `uuid`        | No       | —                   | `FK (session_id, room_id) -> game_sessions(id, room_id) ON DELETE CASCADE`, `INDEX`                                                                                                            | Session & room scope.                                                                     |
| `room_id`              | `uuid`        | No       | —                   | `NOT NULL`                                                                                                                                                                                     | Room scope key binding session, answer, and team.                                         |
| `player_answer_id`     | `uuid`        | No       | —                   | `FK (player_answer_id, session_id, session_question_id, room_player_id) -> player_answers(id, session_id, session_question_id, room_player_id) ON DELETE CASCADE`, `UNIQUE (player_answer_id)` | Guarantees exact consistency with `player_answers` and 1 event per answer.                |
| `room_player_id`       | `uuid`        | No       | —                   | `NOT NULL`, `INDEX`                                                                                                                                                                            | Recipient player (validated via composite FK to `player_answers`).                        |
| `team_id`              | `uuid`        | Yes      | `NULL`              | `FK (team_id, room_id) -> teams(id, room_id)` + `BEFORE DELETE` trigger `fn_clear_score_event_team_ref()` (`team_id = NULL`)                                                                   | Same-room team snapshot at answer time (`NULL` in individual mode or after team removal). |
| `session_question_id`  | `uuid`        | No       | —                   | `NOT NULL`                                                                                                                                                                                     | Question scored (validated via composite FK to `player_answers`).                         |
| `is_correct`           | `boolean`     | No       | —                   | `NOT NULL`                                                                                                                                                                                     | Correctness flag.                                                                         |
| `base_points`          | `integer`     | No       | `0`                 | `CHECK (base_points >= 0)`                                                                                                                                                                     | Base points awarded.                                                                      |
| `speed_bonus`          | `integer`     | No       | `0`                 | `CHECK (speed_bonus >= 0)`                                                                                                                                                                     | Speed multiplier bonus.                                                                   |
| `streak_bonus`         | `integer`     | No       | `0`                 | `CHECK (streak_bonus >= 0)`                                                                                                                                                                    | Streak multiplier bonus.                                                                  |
| `total_points_awarded` | `integer`     | No       | `0`                 | `CHECK (total_points_awarded = base_points + speed_bonus + streak_bonus)`, `CHECK (is_correct = true OR total_points_awarded = 0)`                                                             | Enforces exact sum and zero-points rule for incorrect answers.                            |
| `response_time_ms`     | `integer`     | No       | —                   | `CHECK (response_time_ms >= 0)`                                                                                                                                                                | Server-measured clamped response time.                                                    |
| `created_at`           | `timestamptz` | No       | `now()`             | `NOT NULL`                                                                                                                                                                                     | Event timestamp.                                                                          |

---

## Infrastructure Table (Outside the 14 Core Domain Tables)

### 15. `room_creation_idempotency` _(Migration 09 — Server-Only)_

Tabel infrastruktur untuk menjamin idempotency pemanggilan `create_room()` (retry TTL 24 jam via `expires_at`) sekaligus mempertahankan tombstone fingerprint selama 7 hari (`retention_until`). RLS aktif dengan `0` policy dan seluruh akses `PUBLIC`/`anon`/`authenticated` dicabut (`service_role` DML only).

| Column                | Data Type     | Nullable | Default                        | Constraints / Indexes                                                                                                        | Purpose                                                                                                                                |
| --------------------- | ------------- | -------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `idempotency_key`     | `text`        | No       | —                              | `PK`, `CHECK (idempotency_key ~ '^[a-zA-Z0-9:_-]{16,128}$')`                                                                 | Client/Edge Function idempotency key (`create_room`).                                                                                  |
| `actor_auth_id`       | `uuid`        | No       | —                              | `FK -> public.profiles(id) ON DELETE CASCADE`, `INDEX room_creation_idempotency_actor_idx`                                   | Authoritative caller identity (`p_actor_auth_id`); actor mismatch rejected with `42501`.                                               |
| `request_fingerprint` | `text`        | No       | —                              | `CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')`                                                                             | SHA-256 hex digest of canonical payload (`quiz_id`, `competition_mode`, `settings`, `max_players`, `team_count`).                      |
| `room_id`             | `uuid`        | Yes      | `NULL`                         | `FK -> public.rooms(id) ON DELETE SET NULL`, `PARTIAL INDEX room_creation_idempotency_room_id_idx WHERE room_id IS NOT NULL` | Bound created room; nullified (`SET NULL`) if room deleted so retries fail deterministically (`P0001 idempotency_result_unavailable`). |
| `created_at`          | `timestamptz` | No       | `pg_catalog.clock_timestamp()` | `NOT NULL`                                                                                                                   | Claim timestamp (updated to `v_actual_claim_at` after lock-wait win).                                                                  |
| `expires_at`          | `timestamptz` | No       | —                              | `CHECK (expires_at > created_at)`                                                                                            | 24-hour idempotent replay window (`created_at + interval '24 hours'`).                                                                 |
| `retention_until`     | `timestamptz` | No       | —                              | `CHECK (retention_until >= expires_at)`, `INDEX room_creation_idempotency_retention_idx`                                     | 7-day tombstone retention (`created_at + interval '7 days'`); cleanup deletes only `retention_until < clock_timestamp()`.              |

---

## Supporting Read-Only RPCs (Dynamic Calculations — Scheduled for Sprint 3B.2B-4 / Later)

- **`get_session_leaderboard(p_session_id uuid)`**: Dynamically computes `DENSE_RANK() OVER (ORDER BY ps.total_score DESC, ps.total_response_time_ms ASC)` joined with `room_players` and `team_members`.
- **`get_team_standings(p_session_id uuid)`**: Dynamically aggregates `SUM(ps.total_score)`, `AVG(ps.total_score)`, and `COUNT(tm.room_player_id)` per `teams` row for Team Battle leaderboards.
