-- ============================================================================
-- Sprint 3B.2A — Migration 04: Game Sessions, Sanitized Questions & Key Isolation
-- Tables: game_sessions, session_questions, session_question_keys
-- ============================================================================

-- 9. game_sessions
CREATE TABLE public.game_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL,
  quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE RESTRICT,
  host_auth_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  game_mode public.game_mode NOT NULL,
  competition_mode public.competition_mode NOT NULL,
  phase public.engine_phase NOT NULL DEFAULT 'lobby',
  current_question_index integer NOT NULL DEFAULT -1,
  total_questions integer NOT NULL,
  question_started_at timestamptz,
  question_closes_at timestamptz,
  config_snapshot jsonb NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT game_sessions_id_room_uk
    UNIQUE (id, room_id),
  CONSTRAINT game_sessions_room_quiz_fk
    FOREIGN KEY (room_id, quiz_id)
    REFERENCES public.rooms(id, quiz_id)
    ON DELETE CASCADE,
  CONSTRAINT game_sessions_host_or_finished_chk
    CHECK (host_auth_id IS NOT NULL OR phase = 'finished'),
  CONSTRAINT game_sessions_cursor_nonneg_chk
    CHECK (current_question_index >= -1),
  CONSTRAINT game_sessions_total_questions_pos_chk
    CHECK (total_questions > 0)
);

CREATE INDEX game_sessions_room_id_idx
  ON public.game_sessions (room_id);

CREATE INDEX game_sessions_host_auth_id_idx
  ON public.game_sessions (host_auth_id);

CREATE TRIGGER trg_game_sessions_set_updated_at
  BEFORE UPDATE ON public.game_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 10. session_questions (player-safe snapshot; NO answer keys stored here)
CREATE TABLE public.session_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.game_sessions(id) ON DELETE CASCADE,
  source_question_id uuid REFERENCES public.quiz_questions(id) ON DELETE SET NULL,
  order_index integer NOT NULL,
  question_type public.question_type NOT NULL,
  prompt text NOT NULL,
  public_options jsonb NOT NULL,
  points integer NOT NULL,
  time_limit_seconds integer NOT NULL,
  media_url text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz,
  closes_at timestamptz,
  revealed_at timestamptz,

  CONSTRAINT session_questions_id_session_uk
    UNIQUE (id, session_id),
  CONSTRAINT session_questions_order_nonneg_chk
    CHECK (order_index >= 0),
  CONSTRAINT session_questions_session_order_uk
    UNIQUE (session_id, order_index),
  CONSTRAINT session_questions_points_range_chk
    CHECK (points BETWEEN 100 AND 5000),
  CONSTRAINT session_questions_time_limit_range_chk
    CHECK (time_limit_seconds BETWEEN 5 AND 120),
  CONSTRAINT session_questions_closes_after_start_chk
    CHECK (closes_at IS NULL OR started_at IS NULL OR closes_at > started_at)
);

CREATE INDEX session_questions_session_id_idx
  ON public.session_questions (session_id);

-- 11. session_question_keys (isolated 1:1 private answer key table)
CREATE TABLE public.session_question_keys (
  session_question_id uuid PRIMARY KEY
    REFERENCES public.session_questions(id) ON DELETE CASCADE,
  correct_answer jsonb NOT NULL,
  explanation text
);
