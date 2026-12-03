-- ============================================================================
-- Sprint 3B.2A — Migration 05: Player Answers, Scores & Score Audit Ledger
-- Tables: player_answers, player_scores, score_events
-- ============================================================================

-- 12. player_answers
CREATE TABLE public.player_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  room_id uuid NOT NULL,
  session_question_id uuid NOT NULL,
  room_player_id uuid NOT NULL,
  submitted_answer jsonb NOT NULL,
  is_correct boolean NOT NULL,
  response_time_ms integer NOT NULL,
  submitted_at timestamptz NOT NULL,

  CONSTRAINT player_answers_composite_uk
    UNIQUE (id, session_id, session_question_id, room_player_id),
  CONSTRAINT player_answers_question_player_uk
    UNIQUE (session_question_id, room_player_id),
  CONSTRAINT player_answers_session_room_fk
    FOREIGN KEY (session_id, room_id)
    REFERENCES public.game_sessions(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT player_answers_question_session_fk
    FOREIGN KEY (session_question_id, session_id)
    REFERENCES public.session_questions(id, session_id)
    ON DELETE CASCADE,
  CONSTRAINT player_answers_player_room_fk
    FOREIGN KEY (room_player_id, room_id)
    REFERENCES public.room_players(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT player_answers_response_time_nonneg_chk
    CHECK (response_time_ms >= 0)
);

CREATE INDEX player_answers_session_id_idx
  ON public.player_answers (session_id);

CREATE INDEX player_answers_session_question_id_idx
  ON public.player_answers (session_question_id);

-- 13. player_scores
CREATE TABLE public.player_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  room_id uuid NOT NULL,
  room_player_id uuid NOT NULL,
  total_score integer NOT NULL DEFAULT 0,
  current_streak integer NOT NULL DEFAULT 0,
  max_streak integer NOT NULL DEFAULT 0,
  correct_count integer NOT NULL DEFAULT 0,
  answered_count integer NOT NULL DEFAULT 0,
  total_response_time_ms bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT player_scores_session_player_uk
    UNIQUE (session_id, room_player_id),
  CONSTRAINT player_scores_session_room_fk
    FOREIGN KEY (session_id, room_id)
    REFERENCES public.game_sessions(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT player_scores_player_room_fk
    FOREIGN KEY (room_player_id, room_id)
    REFERENCES public.room_players(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT player_scores_total_score_nonneg_chk
    CHECK (total_score >= 0),
  CONSTRAINT player_scores_streak_bounds_chk
    CHECK (current_streak >= 0 AND current_streak <= max_streak),
  CONSTRAINT player_scores_max_streak_nonneg_chk
    CHECK (max_streak >= 0),
  CONSTRAINT player_scores_counts_bounds_chk
    CHECK (correct_count >= 0 AND correct_count <= answered_count),
  CONSTRAINT player_scores_answered_nonneg_chk
    CHECK (answered_count >= 0),
  CONSTRAINT player_scores_total_time_nonneg_chk
    CHECK (total_response_time_ms >= 0)
);

CREATE INDEX player_scores_leaderboard_idx
  ON public.player_scores (session_id, total_score DESC, total_response_time_ms ASC);

CREATE TRIGGER trg_player_scores_set_updated_at
  BEFORE UPDATE ON public.player_scores
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 14. score_events
CREATE TABLE public.score_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  room_id uuid NOT NULL,
  player_answer_id uuid NOT NULL,
  room_player_id uuid NOT NULL,
  team_id uuid,
  session_question_id uuid NOT NULL,
  is_correct boolean NOT NULL,
  base_points integer NOT NULL DEFAULT 0,
  speed_bonus integer NOT NULL DEFAULT 0,
  streak_bonus integer NOT NULL DEFAULT 0,
  total_points_awarded integer NOT NULL DEFAULT 0,
  response_time_ms integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT score_events_answer_uk
    UNIQUE (player_answer_id),
  CONSTRAINT score_events_session_room_fk
    FOREIGN KEY (session_id, room_id)
    REFERENCES public.game_sessions(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT score_events_answer_consistency_fk
    FOREIGN KEY (player_answer_id, session_id, session_question_id, room_player_id)
    REFERENCES public.player_answers(id, session_id, session_question_id, room_player_id)
    ON DELETE CASCADE,
  -- Uses default NO ACTION + BEFORE DELETE trigger on teams (see Migration 06)
  -- so cross-version PostgreSQL compatibility (< PG 15) is guaranteed without
  -- attempting to nullify NOT NULL room_id on composite SET NULL.
  CONSTRAINT score_events_team_room_fk
    FOREIGN KEY (team_id, room_id)
    REFERENCES public.teams(id, room_id),
  CONSTRAINT score_events_base_nonneg_chk
    CHECK (base_points >= 0),
  CONSTRAINT score_events_speed_nonneg_chk
    CHECK (speed_bonus >= 0),
  CONSTRAINT score_events_streak_nonneg_chk
    CHECK (streak_bonus >= 0),
  CONSTRAINT score_events_total_sum_chk
    CHECK (total_points_awarded = base_points + speed_bonus + streak_bonus),
  CONSTRAINT score_events_incorrect_zero_chk
    CHECK (is_correct = true OR total_points_awarded = 0),
  CONSTRAINT score_events_response_time_nonneg_chk
    CHECK (response_time_ms >= 0)
);

CREATE INDEX score_events_session_id_idx
  ON public.score_events (session_id);

CREATE INDEX score_events_room_player_id_idx
  ON public.score_events (room_player_id);
