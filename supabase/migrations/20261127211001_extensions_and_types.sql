-- ============================================================================
-- Sprint 3B.2A — Migration 01: Extensions, Enum Types, and Shared Functions
-- Authoritative Reference: docs/architecture/database/
-- Security Note: Schema foundation only; RLS policies added in Sprint 3B.2C.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Application UI role hint only (NEVER used for authorization)
CREATE TYPE public.user_role_hint AS ENUM (
  'guest_teacher',
  'guest_player'
);

CREATE TYPE public.grade_level AS ENUM (
  'elementary',
  'junior_high',
  'senior_high'
);

-- All 20 registered mini-game modes from src/games/registry.ts
CREATE TYPE public.game_mode AS ENUM (
  'quick-quiz',
  'true-false',
  'word-scramble',
  'fill-the-gap',
  'picture-quiz',
  'number-sequence',
  'memory-match',
  'match-it',
  'logic-challenge',
  'word-search',
  'fastest-finger',
  'math-rush',
  'survival-quiz',
  'quiz-racing',
  'boss-battle',
  'put-in-order',
  'map-challenge',
  'draw-and-guess',
  'word-association',
  'mystery-challenge'
);

CREATE TYPE public.competition_mode AS ENUM (
  'individual',
  'team_battle'
);

CREATE TYPE public.quiz_status AS ENUM (
  'draft',
  'ready',
  'archived'
);

CREATE TYPE public.question_type AS ENUM (
  'multiple_choice',
  'true_false',
  'short_answer',
  'sequence',
  'matching',
  'ordering'
);

CREATE TYPE public.room_status AS ENUM (
  'draft',
  'waiting',
  'starting',
  'in_progress',
  'between_questions',
  'completed',
  'closed'
);

CREATE TYPE public.player_connection_status AS ENUM (
  'active',
  'reconnecting',
  'disconnected',
  'kicked'
);

CREATE TYPE public.team_color AS ENUM (
  'purple',
  'blue',
  'yellow',
  'coral'
);

CREATE TYPE public.engine_phase AS ENUM (
  'idle',
  'lobby',
  'countdown',
  'question_active',
  'question_review',
  'leaderboard',
  'finished'
);

-- Shared trigger function to stamp updated_at using wall-clock timestamp
CREATE OR REPLACE FUNCTION public.fn_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
