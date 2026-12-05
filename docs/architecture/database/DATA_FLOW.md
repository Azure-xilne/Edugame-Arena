# EduGame Arena — End-to-End Data Flows (Migrations 01–11 & Sprint 3C.2 Alignment)

> **Status**:
>
> - **Implemented & Verified Staging (`PostgreSQL 17.12`):** **Migrations `01–11`** (core schema, hardening, Identity/Quiz/Room/Team RPCs, RLS policies Migration `10`, and Solo Assignments/Play Migration `11`). Database **Main/Production** has not been modified.
> - **Implemented Application Foundation (Sprint 3C.1–3C.2):** Auth bootstrap & cloud quiz sync (`src/services/supabase/authBootstrap.ts`, `src/services/quizzes/`), six hardened Solo Assignment Edge Functions (`supabase/functions/`), and typed `AssignmentService` (`src/services/assignments/`).
> - **Planned / Not Yet Implemented:** Live multiplayer classroom Edge Functions (`create_room`, `join_room_by_code`, gameplay round lifecycle), `realtime.messages` RLS, assignment/solo frontend UI, and Edge Function live Staging deployment.

---

## 1. Guest Teacher: Auth, Quiz Creation, Migration & Account Deletion

```mermaid
sequenceDiagram
    participant T as Guest Teacher Browser
    participant LS as localStorage (Sprint 2)
    participant Auth as Supabase Anonymous Auth
    participant RPC as PostgreSQL RPCs (Implemented 3B.2B-2)
    participant DB as PostgreSQL (profiles / quizzes / questions / options)

    T->>Auth: signInAnonymously() (appRoleHint: guest_teacher)
    Auth-->>T: JWT with auth.uid()
    T->>RPC: upsert_my_profile(...) [authenticated]
    opt Existing Sprint 2 localStorage drafts present
        T->>LS: Read edugame_arena_quizzes_v1
        T->>RPC: import_local_quizzes(drafts) [authenticated]
        RPC->>DB: Idempotent insert via UNIQUE (owner_auth_id, legacy_local_id)
    end
    T->>RPC: save_quiz(payload) [authenticated]
    RPC->>DB: Validate 6 QuestionTypes, sync question_options.is_correct from correct_answer

    opt Account deletion or anonymous profile expiration
        RPC->>DB: anonymize_and_prepare_account_deletion [service_role] or BEFORE DELETE trigger
        DB->>DB: Stamp deletion_pending_at, close rooms, finish sessions, purge/archive quizzes, nullify auth refs
        DB->>Auth: Delete profiles & auth.users cleanly without FK/CHECK failure
    end
```

### Sprint 3C.1 Application Sync, Auth Bootstrap & Fallback Architecture

1. **Auth & Profile Bootstrap (`src/services/supabase/authBootstrap.ts`)**:
   - `bootstrapSupabaseProfile` verifies an active session (using `auth.getSession()` + `auth.getUser()`) or initiates `signInAsAnonymousGuest` (`guest_teacher` / `guest_player`) when no session exists yet.
   - Concurrent React renders and repeated mounts are deduplicated in-flight and per active `userId`. If an established session disappears or unexpectedly switches user IDs, bootstrap halts with `'session_expired'` or `'identity_mismatch'` rather than silently swapping identities.
   - Immediately invokes `upsert_my_profile` (linking any existing `gt_...` local identifier from `peekGuestTeacherProfile` for `guest_teacher` only) and validates `profile.id === userId` before permitting cloud quiz operations.
   - If Supabase Anonymous Sign-Ins are disabled on the backend, `'disabled_in_dashboard'` is surfaced directly without bypass attempts.
2. **Profile Lifecycle & Server Ownership**:
   - `public.profiles` stores `is_anonymous`, UI hint `last_role_hint`, and `legacy_guest_teacher_id`; direct client `UPDATE` is revoked so all mutations run via `upsert_my_profile`. Accounts with `deletion_pending_at IS NOT NULL` reject quiz/assignment mutations cleanly.
3. **Local-to-Cloud Quiz Import & ID Mapping (`src/services/quizzes/supabaseQuizRepository.ts`)**:
   - Sprint 2 local draft IDs (`quiz_...`) are not PostgreSQL UUIDs and are never sent directly as cloud `save_quiz` row IDs for creation.
   - Unmapped local drafts are imported through `import_local_quizzes` (in batches of up to 50), which persists `(owner_auth_id, legacy_local_id)` under `quizzes_owner_legacy_local_uidx` so retries remain idempotent without creating duplicates.
   - Returned `legacyLocalId -> quizId` mappings are cached per `authUserId` in `CloudQuizMappingStore` (`edugame_arena_cloud_quiz_mappings_v1`). Subsequent loads, edits (`save_quiz`), duplicates, and deletions (`soft_delete_quiz`) always operate on the authoritative Supabase UUID.
4. **Repository Selection & Fallback Behavior (`src/services/quizzes/quizSyncService.ts`)**:
   - `TeacherQuizSyncService` coordinates `SupabaseQuizRepository` (cloud primary) and `LocalStorageQuizRepository` (`src/services/quizzes/localStorageQuizRepository.ts`):
     - **Missing env / Disabled anonymous auth / Profile failure / Network loss:** Falls back transparently to local browser storage, preserves local drafts untouched, and tags UI results as `persistence: 'local_only'` with explicit recovery notices (never claiming a cloud save succeeded).
     - **Partial import failures:** Successfully imported drafts use cloud UUIDs while failed local drafts stay intact in `localStorage` and remain visible under `syncState = 'partial_import'`.
     - **Validation or authorization rejection (`22023` / `42501`):** Surfaces the error directly and does not silently fall back to `localStorage`.

---

## 2. Room Creation, Team Setup & Guest Player Join / Leave / Reconnect _(Edge Functions & Migration 11 Planned)_

```mermaid
sequenceDiagram
    participant T as Host Teacher
    participant P as Guest Player
    participant EF as Edge Functions (Planned / Not Implemented)
    participant RPC as PostgreSQL RPCs
    participant DB as PostgreSQL (Source of Truth)
    participant RT as Private Realtime (room:CODE — Notification Transport)

    T->>EF: create_room (Authorization: Bearer JWT)
    EF->>EF: auth.getUser() -> verified actor ID
    EF->>RPC: create_room(actor_auth_id, ...) [service_role]
    RPC->>DB: Claim room_creation_idempotency -> create rooms & teams
    EF-->>T: Room { roomId, roomCode, teams, idempotentHit }
    T->>RT: Subscribe (private: true, planned Migration 11) & track Presence (playerId: 'host', connectionStatus: 'active')

    P->>EF: join_room_by_code (Authorization: Bearer JWT)
    EF->>EF: auth.getUser() -> verified actor ID
    EF->>RPC: join_room_by_code(actor_auth_id, room_code, nickname, avatar) [service_role]
    RPC->>DB: kicked (42501) / reconnect / rejoin / fresh INSERT
    EF->>RT: Server Broadcast player:roster_updated (action, no V1 activePlayerCount, emittedAt)
    EF-->>P: Player membership { roomId, roomPlayerId, joinKind, teamId }
    P->>RT: Subscribe & track Presence (playerId: room_players.id, connectionStatus: 'active')
    T->>DB: Reconcile explicit safe room_players & team_members columns when notified or on mismatch

    note over P,DB: Target flow for assign_team & leave_room (Planned Separate Revocation Migration):
    P->>EF: assign_team / leave_room (Authorization: Bearer JWT)
    EF->>EF: auth.getUser() -> verified actor ID
    EF->>RPC: restricted service_role RPC (p_actor_auth_id, ...) -> DB mutation
    EF->>RT: Server Broadcast player:roster_updated (even on retry alreadyLeft/alreadyKicked if active; requiresRosterResync)
    P->>DB: Fallback / reconnect state reconciliation from PostgreSQL
```

### Reconnection, Reconciliation & Retry Recovery Path

1. Browser mempertahankan sesi Anonymous Auth (`persistSession: true`, `auth.uid()` yang sama) dan memanggil `heartbeat_room_player(p_room_id)` (`authenticated` ONLY, Migration `09`).
2. Saat reload/reconnect, `join_room_by_code` (via Edge Function -> `service_role` RPC) mengeksekusi cabang `reconnect` ketika `left_at IS NULL` dan `connection_status <> 'kicked'`.
3. **PostgreSQL sebagai Source of Truth:** Broadcast (`player:roster_updated`, `emittedAt` hanya untuk observability) bertindak sebagai _notification/invalidation transport_. Klien merekonsiliasi roster (`room_players` 9 kolom aman, `teams`, `team_members`) serta status sesi langsung dari PostgreSQL.
4. **Pemulihan Retry `leave_room` / `kick_room_player`:** Jika HTTP Broadcast gagal setelah mutasi DB commit dan klien/host me-retry sehingga RPC mengembalikan `alreadyLeft: true` atau `alreadyKicked: true` pada room aktif, Edge Function **tetap memancarkan Broadcast** (`player:roster_updated` dengan `requiresRosterResync: true`) agar peserta lain segera menarik snapshot roster terbaru dari DB.
5. **Pencabutan Direct RPC Terpisah:** Hingga migration terpisah _(di luar Migration `11` dan tanpa mengubah Migration `09`)_ dibuat untuk menyediakan overload `service_role` ber-`p_actor_auth_id` dan mencabut `EXECUTE` dari `authenticated`, `leave_room` & `assign_team` di DB baseline saat ini masih `authenticated` ONLY (Edge Function tidak boleh mengandalkan pemanggilan client `authenticated` setelah pencabutan terjadi).

---

## 3. Live Gameplay Round, Rematch Flow & Authoritative Server Scoring _(Planned / Not Yet Implemented)_

```mermaid
sequenceDiagram
    participant T as Host Teacher
    participant P as Guest Player
    participant EF as Edge Functions (Planned — service_role Broadcast)
    participant DB as PostgreSQL (ACID + FOR SHARE/UPDATE)
    participant RT as Private Realtime (room:CODE)

    T->>EF: start_game_session(room_id) [JWT -> auth.getUser()]
    EF->>DB: Lock rooms FOR UPDATE; allocate new room_code if rematch
    EF->>DB: Snapshot session_questions (strip is_correct & raw V1 option_metadata) + session_question_keys
    opt Rematch channel migration
        EF->>RT: Server Broadcast room:rematch_started (sessionId? optional, emittedAt) on room:OLD_CODE
    end
    EF->>RT: Server Broadcast room:status_changed (roomStatus: 'starting', phase: 'countdown', emittedAt) on room:ACTIVE_CODE

    T->>EF: advance_question(session_id) [JWT -> auth.getUser()]
    EF->>DB: Set status='in_progress', phase='question_active', started_at=clock_timestamp()
    EF->>RT: Server Broadcast question:started (V1 publicOptions without raw optionMetadata, timeLimitSeconds, emittedAt)

    P->>EF: submit_answer(session_question_id, submitted_answer) [JWT -> auth.getUser()]
    EF->>DB: submit_answer_tx: FOR SHARE locks -> validate phase -> clock_timestamp() -> SQL grading
    EF-->>P: Private HTTP receipt { accepted: true, alreadySubmitted }
    EF->>RT: Server Broadcast answer:progress { sessionId, sessionQuestionId, answeredCount, activePlayerCount, emittedAt }

    T->>EF: reveal_question_review(session_question_id) [JWT -> auth.getUser()]
    EF->>DB: Lock rooms -> game_sessions FOR UPDATE; set status='between_questions', phase='question_review'
    EF->>EF: Validate correctAnswer at runtime per questionType (Planned)
    EF->>RT: Server Broadcast question:reviewed (questionType, correctAnswer, explanation, optionDistribution, emittedAt)
    EF->>RT: Server Broadcast leaderboard:updated (individualStandings, teamStandings, emittedAt)

    opt Show intermediate leaderboard
        T->>EF: show_leaderboard(session_id) [JWT -> auth.getUser()]
        EF->>DB: Set phase='leaderboard'
        EF->>RT: Server Broadcast leaderboard:updated (phase: 'leaderboard', emittedAt)
    end

    T->>EF: complete_game_session(session_id) [JWT -> auth.getUser()]
    EF->>DB: Set phase='finished', status='completed', ended_at=clock_timestamp()
    EF->>RT: Server Broadcast session:completed (roomId, sessionId, competitionMode, phase: 'finished', endedAt, emittedAt)
```

---

## 4. Solo Assignments & Edge Function Flow _(Implemented Sprint 3C.2–3C.6; Staging Verified Sprint 3C.7–3C.8)_

```mermaid
sequenceDiagram
    participant T as Teacher Browser
    participant S as Student Browser
    participant Auth as Supabase Auth / Read RPCs (authenticated)
    participant EF as Solo Edge Functions (JWT + service_role)
    participant DB as PostgreSQL (Migration 11)

    T->>Auth: bootstrapSupabaseProfile(guest_teacher) + save_quiz / import_local_quizzes
    T->>EF: POST /create-quiz-assignment [Authorization: Bearer JWT]
    EF->>Auth: userClient.auth.getUser() -> verifiedUser.id (401 if invalid; 403 if spoofed actor)
    EF->>DB: create_quiz_assignment(p_actor_auth_id = verifiedUser.id, ...) [service_role]
    DB-->>T: { assignmentId, assignmentCode, status: 'active', ... }

    S->>Auth: bootstrapSupabaseProfile(guest_player)
    S->>Auth: RPC open_quiz_assignment(p_assignment_code) [authenticated -> auth.uid()]
    Auth-->>S: Assignment metadata + attemptsRemaining + activeAttempt (zero answer keys)

    S->>EF: POST /start-assignment-attempt [Authorization: Bearer JWT]
    EF->>Auth: userClient.auth.getUser() -> verifiedUser.id
    EF->>DB: start_assignment_attempt(p_actor_auth_id, ...) [service_role] -> snapshot keys privately
    DB-->>S: Initial question or resumed state (question_review / question_active)

    S->>EF: POST /submit-solo-answer [attemptId, sessionQuestionId, submittedAnswer]
    EF->>DB: submit_solo_answer(p_actor_auth_id, ...) [service_role] -> grade via session_question_keys
    DB-->>S: Review feedback + score update

    opt Next question / reload recovery / final completion
        S->>Auth: RPC get_solo_attempt_state(attemptId) [authenticated -> reconnect read]
        S->>EF: POST /advance-solo-question -> advance_solo_question(p_actor_auth_id, ...)
        S->>EF: POST /complete-solo-attempt -> complete_solo_attempt(p_actor_auth_id, ...)
    end

    T->>Auth: RPC get_assignment_results(assignmentId) [authenticated -> teacher owner only]
    T->>EF: POST /update-assignment-status [status: 'active' | 'closed' | 'archived']
    EF->>DB: update_assignment_status(p_actor_auth_id, ...) [service_role]
```

- **Read-Only vs. Service-Role Mutation Boundary (`src/services/assignments/assignmentService.ts`)**:
  - `openQuizAssignment`, `getSoloAttemptState`, `getAssignmentResults`, and `listTeacherAssignments` invoke `authenticated` RPCs / RLS `SELECT` directly with the user's JWT.
  - `createQuizAssignment`, `updateAssignmentStatus`, `startAssignmentAttempt`, `submitSoloAnswer`, `advanceSoloQuestion`, and `completeSoloAttempt` invoke their respective Edge Functions without passing any client actor ID and without silently retrying non-idempotent mutations on network failures.
