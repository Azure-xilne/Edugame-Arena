# EduGame Arena — Sprint Roadmap (V1 Launch: Nov 27, 2026)

## Sprint 1 — Foundation & Project Initialization (Completed)

- React + Vite + TypeScript + Tailwind CSS v4 setup, ESLint, Prettier, Vitest.
- Modular folder architecture (`app`, `components/ui`, `features`, `game-engine`, `games`, `services`, `stores`, `schemas`, `types`, `utils`, `styles`, `docs`).
- Design tokens and UI primitives with playful purple/blue/yellow/coral palette.
- 8 registered routes with navigable placeholder views.
- Typed Supabase client & Realtime contracts with zero required credentials.
- 20-game registry and core contracts.

## Sprint 2 — Teacher Experience & Quiz Builder (Current)

- Guest Teacher local identity persistence (`edugame_arena_guest_teacher_v1`) without registration.
- Teacher Dashboard (`/teacher`) with draft metrics, recent quizzes, and first-time empty state.
- Quiz Library (`/teacher/quizzes`) with search, draft status & subject filters, edit, duplicate, confirmed delete, and 20-template catalog.
- Quiz Creator (`/teacher/create` and `/teacher/create?quizId=<id>`) supporting Multiple Choice & True/False questions, single correct answer selection, timers, points, explanations, reordering, duplication, and Zod validation.
- Versioned `QuizRepository` abstraction (`LocalStorageQuizRepository` under `edugame_arena_quizzes_v1`) with safe recovery from malformed data.
- All 20 game templates remain marked `planned` until real gameplay is implemented and tested.

## Sprint 3 — Playable Quick Quiz, Supabase Backend & Realtime Rooms

- Provision Supabase project, PostgreSQL schema (`quizzes`, `questions`, `game_sessions`, `players`, `teams`, `score_events`), and RLS policies.
- Implement `SupabaseQuizRepository` behind `QuizRepository` and enable Supabase Anonymous Auth for Guest Teachers and Guest Players.
- Build live room creation, 6-character room code lookup (`/join`), and Realtime Presence lobby (`/room/:roomCode`).
- Implement playable **01 · Quick Quiz** engine adapter and gameplay UI (`/game/:sessionId`), updating `quick-quiz` status to `playable` once verified.
- Configure Edge Function for authoritative answer submission and scoring.

## Sprint 3B — PostgreSQL Schema, Security Hardening & Verification (Completed on Staging)

- Designed and implemented Migrations `01–11` (`profiles`, `quizzes`, `quiz_questions`, `question_options`, `rooms`, `room_players`, `teams`, `team_members`, `room_creation_idempotency`, `game_sessions`, `session_questions`, `session_question_keys`, `player_answers`, `player_scores`, `score_events`, `quiz_assignments`, `quiz_assignment_attempts`).
- Enforced Row-Level Security (`RLS`), answer-key table isolation (`session_question_keys`), `service_role`-only mutation RPC boundaries, and trigger-backed profile deletion anonymization (`fn_prepare_profile_deletion`).
- Verified Migrations `01–11` atomically on `EduGame-Arena-Staging` (`kpdkjmauvcvjqvhthtcf`, PostgreSQL `17.12`) with SQL verification suites and multi-session concurrency harnesses.

## Sprint 3C — Cloud Quiz Foundation, Edge Functions, Assignments & Solo Mode

- **Sprint 3C.0 – 3C.1 (Auth Bootstrap & Cloud Quiz Foundation — Completed)**:
  - Aligned `Database` TypeScript types with Migrations `01–11` (`assignment_status = active | closed | archived`).
  - Implemented `bootstrapSupabaseProfile` (`upsert_my_profile`), `SupabaseQuizRepository`, `CloudQuizMappingStore`, and idempotent Sprint 2 local-to-cloud quiz import (`import_local_quizzes`).
- **Sprint 3C.2 (Secure Edge Functions & Assignment Services — Completed)**:
  - Implemented `_shared/` Zero-Trust Edge runtime helpers (`denoEntrypoint.ts`, `edgeHandler.ts`, `supabaseClients.ts`, `validation.ts`, `errors.ts`, `cors.ts`) and 6 Edge Functions (`create-quiz-assignment`, `update-assignment-status`, `start-assignment-attempt`, `submit-solo-answer`, `advance-solo-question`, `complete-solo-attempt`).
  - Built typed frontend `AssignmentService` for authenticated read RPCs and Edge Function mutations.
- **Sprint 3C.3 – 3C.5 (Teacher Assignments, Solo Gameplay & Teacher Results — Completed)**:
  - Implemented Teacher assignment creation (`/teacher/assignments/new`), list & detail lifecycle management (`/teacher/assignments/:assignmentId`), and RPC-backed Teacher Results (`AssignmentResultsSection` via `get_assignment_results`).
  - Implemented single-player Student discovery (`/solo`, `/assign/:code`), independent solo play & `F5` resume (`/solo/attempt/:attemptId`), and server-authoritative scorecard review (`SoloResultsView`).
- **Sprint 3C.6 – 3C.8 (Deno Validation, Staging Deployment & Integration Testing — Completed on Staging)**:
  - Hardened lazy post-auth `service_role` client instantiation and explicit disallowed-origin rejection (`403 origin_not_allowed`); verified all 6 Edge Functions and shared modules with `deno check` (`deno 2.9.8`).
  - Deployed all 6 Edge Functions to `EduGame-Arena-Staging` (`kpdkjmauvcvjqvhthtcf`, `verify_jwt: true`), configured `EDUGAME_ALLOWED_ORIGINS=http://localhost:5173`, verified `external.anonymous_users = true`, passed all 7 health checks and 14/14 3-session Staging API/RPC integration scenarios, and completed Read-Only Production Preflight (`scpuprqspcvwwzokdypk`).
- **Sprint 3C.9A – 3C.12 (Verification, Hardened Backup, Staging Cleanup & Finalization Prep — Completed on Staging)**:
  - Recorded manual Microsoft Edge PASS verification for Teacher quiz/assignment creation, Student solo play, `in_progress` Teacher Results visibility, `F5` resume, final scorecard, completed Teacher Results, and `closed` assignment rejection (`Unauthorized UI` browser click-through remains not verified; API/RPC & SQL RLS cross-user denials passed).
  - Updated `.gitignore` to exclude `supabase/.temp/`, authored [PRODUCTION_DEPLOYMENT_RUNBOOK.md](./PRODUCTION_DEPLOYMENT_RUNBOOK.md), and documented logical backup scope vs. unverified full Supabase disaster recovery limitations.
  - Hardened the logical Staging backup exporter (`kpdkjmauvcvjqvhthtcf-2026-12-05T00-17-43Z`) and verified atomic `PostgreSQL 17.12` restoration (`30/30` `auth.users`, `323/323` `public` rows, `0` skipped, PK/FK/JSONB parity; platform exception `rls_auto_enable()`).
  - Executed approved atomic Tier 1 Staging cleanup (`25` `auth.users`, `24` `profiles`, `9` `quizzes`, `19` `quiz_questions`, `46` `question_options`, `9` `quiz_assignments`, `7` `quiz_assignment_attempts`, `7` `rooms`, `7` `room_players`, `7` `game_sessions`, `15` `session_questions`, `15` `session_question_keys`, `9` `player_answers`, `7` `player_scores`, `9` `score_events` removed) while retaining Tier 2 manual fixtures, Migration 11 concurrency baseline, and 2 ambiguous pre-existing anonymous accounts (`5` `auth.users`, `3` `profiles`, `4` `quizzes`, `4` `quiz_assignments`, `6` `quiz_assignment_attempts`, `0` FK orphans), verified by non-destructive post-cleanup smoke checks.

## Sprint 3C.13 / 3D — Git Commit & Authorized Production Rollout (Next)

- Review the non-overlapping Git commit plan (`docs.zip` excluded and preserved), commit approved repository changes, and perform separately authorized Production schema audit, Edge deployment, and smoke verification (`scpuprqspcvwwzokdypk`; currently undeployed and untouched).

## Sprint 4 — Live Multiplayer Rooms, Team Battle & Hosted Frontend Deploy (Planned)

- Connect live Quick Quiz gameplay to Supabase Realtime broadcasts and Edge Function scoring.
- Support Team Battle squad assignment and aggregated team podiums.
- Run full end-to-end verification, configure Vercel SPA routing and environment variables, and deploy V1 by 20:00 WIB.
