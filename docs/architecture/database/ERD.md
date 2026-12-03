# EduGame Arena — Entity Relationship Diagram (ERD — Sprint 3B.2B-3 Baseline)

> **Status**: Implementation Baseline — **Migration 01–09** telah diterapkan dan diverifikasi pada **EduGame Arena Staging** (`PostgreSQL 17.12`), mencakup 14 tabel domain inti dan 1 tabel infrastruktur tambahan (`room_creation_idempotency`); RLS policies dijadwalkan pada **Sprint 3B.2C**; database **Main/Production** belum disentuh maupun diubah.

## 1. Mermaid Entity Relationship Diagram

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : "maps 1:1 via auth.uid()"
    PROFILES |o--o{ QUIZZES : "owns (SET NULL after cleanup)"
    QUIZZES ||--o{ QUIZ_QUESTIONS : "contains"
    QUIZ_QUESTIONS ||--o{ QUESTION_OPTIONS : "has options"

    PROFILES |o--o{ ROOMS : "hosts (SET NULL after close)"
    PROFILES ||--o{ ROOM_CREATION_IDEMPOTENCY : "claims create_room key (CASCADE)"
    ROOMS |o--o{ ROOM_CREATION_IDEMPOTENCY : "tombstones ref (SET NULL)"
    QUIZZES ||--o{ ROOMS : "templates (RESTRICT)"
    ROOMS ||--o{ ROOM_PLAYERS : "admits"
    PROFILES |o--o{ ROOM_PLAYERS : "joins as (SET NULL)"

    ROOMS ||--o{ TEAMS : "organizes (team_battle)"
    TEAMS ||--o{ TEAM_MEMBERS : "groups (team_id, room_id)"
    ROOM_PLAYERS ||--o| TEAM_MEMBERS : "assigned 0..1 (room_player_id, room_id)"

    ROOMS ||--o{ GAME_SESSIONS : "runs (room_id, quiz_id)"
    QUIZZES ||--o{ GAME_SESSIONS : "snapshots from (RESTRICT)"
    GAME_SESSIONS ||--o{ SESSION_QUESTIONS : "freezes"
    QUIZ_QUESTIONS |o--o{ SESSION_QUESTIONS : "sourced from (SET NULL)"
    SESSION_QUESTIONS ||--|| SESSION_QUESTION_KEYS : "isolates answer key"

    SESSION_QUESTIONS ||--o{ PLAYER_ANSWERS : "receives (sq_id, session_id)"
    ROOM_PLAYERS ||--o{ PLAYER_ANSWERS : "submits (rp_id, room_id)"
    GAME_SESSIONS ||--o{ PLAYER_ANSWERS : "scopes (session_id, room_id)"

    GAME_SESSIONS ||--o{ PLAYER_SCORES : "tracks (session_id, room_id)"
    ROOM_PLAYERS ||--o{ PLAYER_SCORES : "accumulates (rp_id, room_id)"
    PLAYER_ANSWERS ||--o| SCORE_EVENTS : "awards (pa_id, session, sq, rp)"
    TEAMS |o--o{ SCORE_EVENTS : "attributes (team_id, room_id)"

    PROFILES {
        uuid id PK
        boolean is_anonymous
        user_role_hint last_role_hint
        text display_name
        text avatar_emoji
        text legacy_guest_teacher_id UK
        timestamptz deletion_pending_at
        timestamptz created_at
        timestamptz updated_at
    }

    ROOM_CREATION_IDEMPOTENCY {
        text idempotency_key PK
        uuid actor_auth_id FK
        text request_fingerprint
        uuid room_id FK
        timestamptz created_at
        timestamptz expires_at
        timestamptz retention_until
    }

    QUIZZES {
        uuid id PK
        uuid owner_auth_id FK
        text legacy_local_id
        text title
        text description
        text subject
        text grade_level
        text game_mode
        text default_competition_mode
        text status
        jsonb mode_config
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }

    QUIZ_QUESTIONS {
        uuid id PK
        uuid quiz_id FK
        int order_index
        text question_type
        text prompt
        jsonb correct_answer
        text explanation
        int points
        int time_limit_seconds
        text media_url
        jsonb metadata
        timestamptz created_at
        timestamptz updated_at
    }

    QUESTION_OPTIONS {
        uuid id PK
        uuid question_id FK
        int order_index
        text label
        boolean is_correct
        jsonb option_metadata
        timestamptz created_at
        timestamptz updated_at
    }

    ROOMS {
        uuid id PK
        text room_code
        uuid quiz_id FK
        uuid host_auth_id FK
        text game_mode
        text competition_mode
        text status
        jsonb settings
        boolean is_locked
        int max_players
        timestamptz created_at
        timestamptz updated_at
        timestamptz closed_at
    }

    ROOM_PLAYERS {
        uuid id PK
        uuid room_id FK
        uuid auth_user_id FK
        text nickname
        text avatar_emoji
        boolean is_connected
        text connection_status
        timestamptz last_seen_at
        timestamptz joined_at
        timestamptz left_at
    }

    TEAMS {
        uuid id PK
        uuid room_id FK
        text name
        text color
        int slot_index
        timestamptz created_at
    }

    TEAM_MEMBERS {
        uuid id PK
        uuid team_id FK
        uuid room_id FK
        uuid room_player_id FK
        timestamptz assigned_at
    }

    GAME_SESSIONS {
        uuid id PK
        uuid room_id FK
        uuid quiz_id FK
        uuid host_auth_id FK
        text game_mode
        text competition_mode
        text phase
        int current_question_index
        int total_questions
        timestamptz question_started_at
        timestamptz question_closes_at
        jsonb config_snapshot
        timestamptz started_at
        timestamptz ended_at
        timestamptz created_at
        timestamptz updated_at
    }

    SESSION_QUESTIONS {
        uuid id PK
        uuid session_id FK
        uuid source_question_id FK
        int order_index
        text question_type
        text prompt
        jsonb public_options
        int points
        int time_limit_seconds
        text media_url
        jsonb metadata
        timestamptz started_at
        timestamptz closes_at
        timestamptz revealed_at
    }

    SESSION_QUESTION_KEYS {
        uuid session_question_id PK
        jsonb correct_answer
        text explanation
    }

    PLAYER_ANSWERS {
        uuid id PK
        uuid session_id FK
        uuid room_id FK
        uuid session_question_id FK
        uuid room_player_id FK
        jsonb submitted_answer
        boolean is_correct
        int response_time_ms
        timestamptz submitted_at
    }

    PLAYER_SCORES {
        uuid id PK
        uuid session_id FK
        uuid room_id FK
        uuid room_player_id FK
        int total_score
        int current_streak
        int max_streak
        int correct_count
        int answered_count
        bigint total_response_time_ms
        timestamptz updated_at
    }

    SCORE_EVENTS {
        uuid id PK
        uuid session_id FK
        uuid room_id FK
        uuid player_answer_id FK
        uuid room_player_id FK
        uuid team_id FK
        uuid session_question_id FK
        boolean is_correct
        int base_points
        int speed_bonus
        int streak_bonus
        int total_points_awarded
        int response_time_ms
        timestamptz created_at
    }
```

---

## 2. Cardinality, Composite Keys & Delete Behavior Summary

| Parent -> Child                                                            | Cardinality | Key / Constraint                                                                                          | Delete Behavior                                        | Notes                                                                                                                                                  |
| -------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth.users` -> `profiles`                                                 | `1 : 1`     | `profiles.id -> auth.users(id)`                                                                           | `CASCADE` (`BEFORE DELETE` trigger prepares refs)      | Trigger closes active rooms, finishes active sessions, and nullifies historical FKs before `CASCADE`.                                                  |
| `profiles` -> `quizzes`                                                    | `0..1 : N`  | `quizzes.owner_auth_id -> profiles(id)`                                                                   | `SET NULL`                                             | Drafts unreferenced by `rooms` or `game_sessions` purged on deletion; referenced quizzes soft-deleted (`deleted_at`) & retained.                       |
| `quizzes` -> `quiz_questions`                                              | `1 : N`     | `quiz_questions.quiz_id -> quizzes(id)`                                                                   | `CASCADE`                                              | `UNIQUE (quiz_id, order_index) DEFERRABLE`.                                                                                                            |
| `quiz_questions` -> `question_options`                                     | `1 : N`     | `question_options.question_id -> quiz_questions(id)`                                                      | `CASCADE`                                              | `UNIQUE (question_id, order_index) DEFERRABLE`.                                                                                                        |
| `quizzes` -> `rooms`                                                       | `1 : N`     | `rooms.quiz_id -> quizzes(id)`                                                                            | `RESTRICT`                                             | Prevents hard-deleting quizzes used by rooms; teachers soft-delete via `deleted_at`.                                                                   |
| `profiles` -> `rooms`                                                      | `0..1 : N`  | `rooms.host_auth_id -> profiles(id)`                                                                      | `SET NULL`                                             | `BEFORE DELETE` closes active rooms (`status = 'closed'`) before setting `host_auth_id = NULL`.                                                        |
| `profiles` -> `room_creation_idempotency` _(Infrastructure)_               | `1 : N`     | `room_creation_idempotency.actor_auth_id -> profiles(id)`                                                 | `CASCADE`                                              | Tracks `create_room` SHA-256 fingerprint, 24h retry TTL, and 7-day tombstone retention per actor.                                                      |
| `rooms` -> `room_creation_idempotency` _(Infrastructure)_                  | `0..1 : N`  | `room_creation_idempotency.room_id -> rooms(id)`                                                          | `SET NULL`                                             | Preserves tombstone row until `retention_until` even if the target room is deleted (`idempotency_result_unavailable`).                                 |
| `rooms` -> `room_players`                                                  | `1 : N`     | `room_players.room_id -> rooms(id)`                                                                       | `CASCADE`                                              | Partial `UNIQUE (room_id, auth_user_id) WHERE auth_user_id IS NOT NULL` supports reconnection.                                                         |
| `profiles` -> `room_players`                                               | `0..1 : N`  | `room_players.auth_user_id -> profiles(id)`                                                               | `SET NULL`                                             | Preserves student `nickname` and historical scores if anonymous profile expires.                                                                       |
| `rooms` -> `teams`                                                         | `1 : N`     | `teams.room_id -> rooms(id)`                                                                              | `CASCADE`                                              | Exposes `UNIQUE (id, room_id)` for composite child FKs.                                                                                                |
| `teams` + `room_players` -> `team_members`                                 | `1 : 0..1`  | Composite FKs `(team_id, room_id)` & `(room_player_id, room_id)`                                          | `CASCADE`                                              | Guarantees team and player belong to the **same room** and 1 team per player (`UNIQUE (room_id, room_player_id)`).                                     |
| `rooms` -> `game_sessions`                                                 | `1 : N`     | Composite FK `(room_id, quiz_id) -> rooms(id, quiz_id)`                                                   | `CASCADE`                                              | Enforces `game_sessions.quiz_id = rooms.quiz_id`; supports rematches with fresh `room_code` allocation.                                                |
| `quizzes` -> `game_sessions`                                               | `1 : N`     | `game_sessions.quiz_id -> quizzes(id)`                                                                    | `RESTRICT`                                             | Protects historical sessions against quiz hard-deletion.                                                                                               |
| `game_sessions` -> `session_questions`                                     | `1 : N`     | `session_questions.session_id -> game_sessions(id)`                                                       | `CASCADE`                                              | Exposes `UNIQUE (id, session_id)` for composite child FKs.                                                                                             |
| `session_questions` -> `session_question_keys`                             | `1 : 1`     | `session_question_keys.session_question_id`                                                               | `CASCADE`                                              | Isolates `correct_answer` and `explanation` from player reads.                                                                                         |
| `game_sessions` + `session_questions` + `room_players` -> `player_answers` | `1 : 1`     | Composite FKs `(session_id, room_id)`, `(session_question_id, session_id)`, `(room_player_id, room_id)`   | `CASCADE`                                              | Enforces same-room/same-session integrity and `UNIQUE (session_question_id, room_player_id)`.                                                          |
| `game_sessions` + `room_players` -> `player_scores`                        | `1 : 1`     | Composite FKs `(session_id, room_id)` & `(room_player_id, room_id)`                                       | `CASCADE`                                              | Same-room/same-session integrity + `UNIQUE (session_id, room_player_id)`.                                                                              |
| `player_answers` -> `score_events`                                         | `1 : 0..1`  | Composite FK `(player_answer_id, session_id, session_question_id, room_player_id)` & `(team_id, room_id)` | `CASCADE` / `BEFORE DELETE` trigger (`team_id = NULL`) | Prevents mismatched session/question/player/team references in audit ledger; `fn_clear_score_event_team_ref()` nulls `team_id` when a team is deleted. |
