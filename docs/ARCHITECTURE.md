# EduGame Arena — System Architecture

## 1. Tech Stack

- **Frontend**: React 19, Vite 8, TypeScript 6, Tailwind CSS v4 (`@tailwindcss/vite`)
- **Routing**: React Router v7 (`BrowserRouter`)
- **Validation**: Zod v4 (`src/schemas/`)
- **Testing**: Vitest (`src/**/*.test.ts`)
- **Backend (Prepared for Sprint 3/4)**: `@supabase/supabase-js` (PostgreSQL, Anonymous Auth, Realtime, Edge Functions)
- **Hosting Target**: Vercel

## 2. Directory Structure

```text
src/
├── app/                 # App shell, layout, React Router configuration, route pages
├── components/ui/       # Reusable design-system primitives (Button, Card, Badge, Input, StatusNotice)
├── features/            # Domain UI modules (auth, quizzes, rooms, players, teams, results)
├── game-engine/
│   ├── contracts/       # Shared TypeScript interfaces & enums for sessions, questions, scoring
│   ├── core/            # RoomStatus -> EnginePhase mapping & adapter contracts
│   ├── scoring/         # Deterministic score calculation (base + speed + streak)
│   └── timer/           # UTC-based deterministic question timer helper
├── games/               # Authoritative 20-game registry (planned/prototype/playable)
├── schemas/             # Zod input validation schemas (join form, quiz drafts, storage envelope)
├── services/
│   ├── quizzes/         # QuizRepository abstraction & LocalStorageQuizRepository (Sprint 2)
│   ├── supabase/        # Typed Supabase client & graceful unconfigured handling
│   └── realtime/        # Room channel topic & broadcast event contracts
├── stores/              # Lightweight local UI orientation state
├── styles/              # Design tokens (tokens.css) & Tailwind v4 theme setup (index.css)
├── types/               # Shared app-level types (UserRole, RouteSection)
└── utils/               # Pure helpers (cn, formatting, room code normalization)
```

## 3. Routing Architecture

All 8 planned routes are registered in `src/app/router.tsx`:

- `/` — Landing page & design system showcase
- `/teacher` — Guest Teacher Dashboard (metrics, recent quizzes, local teacher ID)
- `/teacher/quizzes` — Quiz Library (search, filter, duplicate, delete) & 20-Template Catalog
- `/teacher/create` — Quiz Creator & Question Editor (supports `?quizId=` & `?template=`)
- `/join` — Guest Player Join screen (with active Zod validation)
- `/room/:roomCode` — Live Room Lobby shell
- `/game/:sessionId` — Active Game Session shell
- `/results/:sessionId` — Final Results & Podium shell

## 4. Local Persistence Architecture (Sprint 2)

- **Repository Abstraction (`src/services/quizzes/types.ts`)**: `QuizRepository` defines `createQuiz`, `getQuiz`, `listQuizzes`, `inspectQuizzes`, `updateQuiz`, `duplicateQuiz`, and `deleteQuiz` so UI components never couple directly to storage internals.
- **Browser Implementation (`LocalStorageQuizRepository`)**: Persists a versioned envelope `{ version: 1, quizzes: Quiz[] }` under `edugame_arena_quizzes_v1` and a local Guest Teacher identity under `edugame_arena_guest_teacher_v1`.
- **Validation & Recovery**: Every payload is validated with Zod (`src/schemas/quiz.ts`). Malformed JSON or corrupted individual quiz entries are skipped safely with diagnostic reporting.
- **Limitation**: `localStorage` drafts are device- and browser-specific and are not cloud-synchronized until Sprint 3 Supabase persistence replaces or syncs with this repository.

## 5. Supabase Integration Architecture (Sprint 1 -> Sprint 3/4)

- Environment variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
- `getSupabaseConfigStatus()` checks for missing, placeholder, or invalid URLs without throwing or triggering network requests.
- `getSupabaseClient()` returns `null` when unconfigured and lazily creates a typed `SupabaseClient<Database>` only when valid credentials exist.
- **Security rule**: Service-role keys are strictly forbidden in frontend code and `.env` is ignored by Git.
- Planned Supabase capabilities (`src/services/supabase/types.ts`):
  1. **Anonymous Auth**: Frictionless guest teacher & player identity tokens (`signInAnonymously()`).
  2. **PostgreSQL + RLS**: `quizzes`, `questions`, `game_sessions`, `players`, `teams`, and `score_events`.
  3. **Realtime**: Channel `room:<ROOM_CODE>` for presence and synchronized question phase broadcasts.
  4. **Edge Functions**: Server-authoritative room code generation, answer verification, and score computation.
