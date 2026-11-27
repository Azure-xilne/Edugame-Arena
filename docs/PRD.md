# EduGame Arena — Product Requirements Document (V1)

## 1. Vision & Target Audience

**EduGame Arena** is a colorful, playful, modern multiplayer educational web platform built for classroom engagement across:

- **Elementary School**
- **Junior High School**
- **Senior High School**

The platform focuses on zero-friction classroom onboarding: teachers launch games quickly as **Guest Teachers**, and students join immediately as **Guest Players** using a 6-character room code and nickname without mandatory account registration.

## 2. V1 Core Roles

- **Guest Teacher**: Creates quizzes using educational game templates, configures game rules (Individual or Team Battle), hosts rooms, controls question flow, and views post-game results.
- **Guest Player**: Joins active rooms via `/join` with a room code and nickname, plays interactive rounds on mobile or desktop, and views live and final standings.

## 3. Competition Modes

1. **Individual Mode**: Each student competes independently for top score, accuracy, speed bonus, and streak bonus.
2. **Team Battle Mode**: Students are grouped into up to 4 colored squads (Purple, Blue, Yellow, Coral) whose member scores aggregate into team standings.

## 4. V1 Scope & Target Milestone

- **Target Deployment Date**: November 27, 2026 by 20:00 WIB (Vercel).
- **V1 First Playable Mini-Game**: **01 · Quick Quiz** (4-option multiple-choice classroom quiz with speed and streak bonuses).
- **Game Library Architecture**: All 20 planned mini-game IDs are registered in `src/games/registry.ts` with explicit implementation statuses (`planned`, `prototype`, `playable`).
- **Backend Platform (Sprint 3/4)**: Supabase PostgreSQL, Anonymous Auth, Realtime, and Edge Functions.

## 5. Non-Goals in Sprint 1

- No fake multiplayer or simulated backend responses.
- No mandatory Supabase credentials or live database calls in Sprint 1.
- No implementation of all 20 mini-games in Sprint 1.
- No deployment or GitHub push in Sprint 1.
