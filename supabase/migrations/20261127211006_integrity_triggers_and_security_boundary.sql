-- ============================================================================
-- Sprint 3B.2A — Migration 06: Integrity Triggers & Default-Deny Security Boundary
-- Note: Granular RLS policies are scheduled for Sprint 3B.2C.
--       All 14 tables enable RLS with zero policies (default-deny) and revoke
--       direct anon access so no table is exposed via unsafe public access.
-- ============================================================================

-- 1. Cross-version safe team deletion handler for score_events
CREATE OR REPLACE FUNCTION public.fn_clear_score_event_team_ref()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE public.score_events
     SET team_id = NULL
   WHERE team_id = OLD.id
     AND room_id = OLD.room_id;
  RETURN OLD;
END;
$$;

CREATE TRIGGER trg_teams_clear_score_event_team
  BEFORE DELETE ON public.teams
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_clear_score_event_team_ref();

-- 2. Deferrable answer-key & option validation for quiz_questions / question_options
CREATE OR REPLACE FUNCTION public.fn_validate_quiz_question_options()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_question_ids uuid[];
  v_question_id uuid;
  v_question_type public.question_type;
  v_correct_answer jsonb;
  v_option_count integer;
  v_matching_count integer;
  v_true_flag_count integer;
  v_target_option_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_question_ids := ARRAY[NEW.question_id];
  ELSIF TG_OP = 'DELETE' THEN
    v_question_ids := ARRAY[OLD.question_id];
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.question_id IS DISTINCT FROM OLD.question_id THEN
      v_question_ids := ARRAY[OLD.question_id, NEW.question_id];
    ELSE
      v_question_ids := ARRAY[NEW.question_id];
    END IF;
  END IF;

  FOREACH v_question_id IN ARRAY v_question_ids LOOP
    SELECT q.question_type, q.correct_answer
      INTO v_question_type, v_correct_answer
      FROM public.quiz_questions q
     WHERE q.id = v_question_id;

    -- Question was deleted (cascade in progress)
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    IF v_question_type NOT IN ('multiple_choice', 'true_false') THEN
      CONTINUE;
    END IF;

    IF jsonb_typeof(v_correct_answer) <> 'string' THEN
      RAISE EXCEPTION 'Question % (%) requires a single option ID string in correct_answer.',
        v_question_id, v_question_type;
    END IF;

    BEGIN
      v_target_option_id := (v_correct_answer #>> '{}')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Question % correct_answer must be a valid option UUID.', v_question_id;
    END;

    SELECT
      COUNT(*),
      COUNT(*) FILTER (WHERE o.id = v_target_option_id),
      COUNT(*) FILTER (WHERE o.is_correct = true)
      INTO v_option_count, v_matching_count, v_true_flag_count
      FROM public.question_options o
     WHERE o.question_id = v_question_id;

    IF v_question_type = 'multiple_choice' AND (v_option_count < 2 OR v_option_count > 6) THEN
      RAISE EXCEPTION 'Multiple choice question % must have between 2 and 6 options (found %).',
        v_question_id, v_option_count;
    END IF;

    IF v_question_type = 'true_false' AND v_option_count <> 2 THEN
      RAISE EXCEPTION 'True/False question % must have exactly 2 options (found %).',
        v_question_id, v_option_count;
    END IF;

    IF v_matching_count <> 1 THEN
      RAISE EXCEPTION 'Question % correct_answer (%) must match exactly one child option.',
        v_question_id, v_target_option_id;
    END IF;

    IF v_true_flag_count <> 1 OR EXISTS (
      SELECT 1
        FROM public.question_options o
       WHERE o.question_id = v_question_id
         AND o.is_correct <> (o.id = v_target_option_id)
    ) THEN
      RAISE EXCEPTION 'Question % question_options.is_correct conflicts with canonical correct_answer.',
        v_question_id;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_question_options_consistency
  AFTER INSERT OR UPDATE OR DELETE ON public.question_options
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_quiz_question_options();

-- Also validate when quiz_questions.question_type or correct_answer is updated
CREATE OR REPLACE FUNCTION public.fn_validate_quiz_question_on_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_option_count integer;
  v_matching_count integer;
  v_true_flag_count integer;
  v_target_option_id uuid;
BEGIN
  IF NEW.question_type NOT IN ('multiple_choice', 'true_false') THEN
    RETURN NULL;
  END IF;

  IF jsonb_typeof(NEW.correct_answer) <> 'string' THEN
    RAISE EXCEPTION 'Question % (%) requires a single option ID string in correct_answer.',
      NEW.id, NEW.question_type;
  END IF;

  BEGIN
    v_target_option_id := (NEW.correct_answer #>> '{}')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Question % correct_answer must be a valid option UUID.', NEW.id;
  END;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE o.id = v_target_option_id),
    COUNT(*) FILTER (WHERE o.is_correct = true)
    INTO v_option_count, v_matching_count, v_true_flag_count
    FROM public.question_options o
   WHERE o.question_id = NEW.id;

  IF NEW.question_type = 'multiple_choice' AND (v_option_count < 2 OR v_option_count > 6) THEN
    RAISE EXCEPTION 'Multiple choice question % must have between 2 and 6 options (found %).',
      NEW.id, v_option_count;
  END IF;

  IF NEW.question_type = 'true_false' AND v_option_count <> 2 THEN
    RAISE EXCEPTION 'True/False question % must have exactly 2 options (found %).',
      NEW.id, v_option_count;
  END IF;

  IF v_matching_count <> 1 THEN
    RAISE EXCEPTION 'Question % correct_answer (%) must match exactly one child option.',
      NEW.id, v_target_option_id;
  END IF;

  IF v_true_flag_count <> 1 OR EXISTS (
    SELECT 1
      FROM public.question_options o
     WHERE o.question_id = NEW.id
       AND o.is_correct <> (o.id = v_target_option_id)
  ) THEN
    RAISE EXCEPTION 'Question % question_options.is_correct conflicts with canonical correct_answer.',
      NEW.id;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_quiz_questions_consistency
  AFTER INSERT OR UPDATE OF question_type, correct_answer ON public.quiz_questions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_validate_quiz_question_on_change();

-- 3. Account deletion / anonymization safeguard BEFORE DELETE on profiles
--    Follows global lock order: profiles -> quizzes -> rooms -> game_sessions -> room_players
CREATE OR REPLACE FUNCTION public.fn_prepare_profile_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
BEGIN
  -- 1. Lock owned quizzes in deterministic order
  PERFORM 1
     FROM public.quizzes q
    WHERE q.owner_auth_id = OLD.id
    ORDER BY q.id ASC
    FOR UPDATE;

  -- 2. Lock hosted rooms in deterministic order and close non-closed rooms
  PERFORM 1
     FROM public.rooms r
    WHERE r.host_auth_id = OLD.id
    ORDER BY r.id ASC
    FOR UPDATE;

  UPDATE public.rooms
     SET status = 'closed',
         closed_at = COALESCE(closed_at, v_now),
         updated_at = v_now
   WHERE host_auth_id = OLD.id
     AND status <> 'closed';

  -- 3. Lock hosted game sessions in deterministic order and finish non-finished sessions
  PERFORM 1
     FROM public.game_sessions gs
    WHERE gs.host_auth_id = OLD.id
    ORDER BY gs.id ASC
    FOR UPDATE;

  UPDATE public.game_sessions
     SET phase = 'finished',
         ended_at = COALESCE(ended_at, v_now),
         updated_at = v_now
   WHERE host_auth_id = OLD.id
     AND phase <> 'finished';

  -- 4. Lock player memberships in deterministic order and anonymize
  PERFORM 1
     FROM public.room_players rp
    WHERE rp.auth_user_id = OLD.id
    ORDER BY rp.id ASC
    FOR UPDATE;

  UPDATE public.room_players
     SET auth_user_id = NULL,
         is_connected = false,
         connection_status = 'disconnected'
   WHERE auth_user_id = OLD.id;

  -- 5. Hard-delete quizzes ONLY when unreferenced by BOTH rooms and game_sessions
  DELETE FROM public.quizzes q
   WHERE q.owner_auth_id = OLD.id
     AND NOT EXISTS (SELECT 1 FROM public.rooms r WHERE r.quiz_id = q.id)
     AND NOT EXISTS (SELECT 1 FROM public.game_sessions gs WHERE gs.quiz_id = q.id);

  -- 6. Soft-delete & anonymize quizzes still referenced by rooms or game_sessions
  UPDATE public.quizzes
     SET deleted_at = COALESCE(deleted_at, v_now),
         status = 'archived',
         owner_auth_id = NULL,
         updated_at = v_now
   WHERE owner_auth_id = OLD.id;

  -- 7. Nullify host_auth_id on closed rooms and finished sessions
  UPDATE public.rooms
     SET host_auth_id = NULL,
         updated_at = v_now
   WHERE host_auth_id = OLD.id;

  UPDATE public.game_sessions
     SET host_auth_id = NULL,
         updated_at = v_now
   WHERE host_auth_id = OLD.id;

  RETURN OLD;
END;
$$;

CREATE TRIGGER trg_profiles_prepare_deletion
  BEFORE DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prepare_profile_deletion();

-- 4. Default-Deny Security Boundary (Zero permissive policies until Sprint 3B.2C)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_question_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.profiles,
  public.quizzes,
  public.quiz_questions,
  public.question_options,
  public.rooms,
  public.room_players,
  public.teams,
  public.team_members,
  public.game_sessions,
  public.session_questions,
  public.session_question_keys,
  public.player_answers,
  public.player_scores,
  public.score_events
FROM PUBLIC, anon;

COMMENT ON TABLE public.session_question_keys IS
  'Sprint 3B.2A: Default-deny RLS enabled. Policies land in Sprint 3B.2C; never expose to players.';
