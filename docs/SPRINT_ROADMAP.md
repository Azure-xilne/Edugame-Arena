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

## Sprint 4 — End-to-End Multiplayer Polish & Vercel Production Deploy

- Connect live Quick Quiz gameplay to Supabase Realtime broadcasts and Edge Function scoring.
- Support Team Battle squad assignment and aggregated team podiums.
- Run full end-to-end verification, configure Vercel SPA routing and environment variables, and deploy V1 by 20:00 WIB.
