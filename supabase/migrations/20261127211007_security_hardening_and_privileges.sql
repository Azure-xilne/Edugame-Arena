-- ============================================================================
-- Sprint 3B.2B-1: Security Hardening, Empty search_path & Least-Privilege Grants
-- Notes:
--   1. Does NOT modify previously applied migrations 01-06.
--   2. Re-declares all 5 existing functions with SET search_path = '' and
--      explicit schema qualification (public.*, pg_catalog.*).
--   3. Locks down EXECUTE on trigger functions and table privileges for
--      PUBLIC, anon, authenticated, and service_role.
--   4. Zero RLS policies are created here (scheduled for Sprint 3B.2C).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Harden existing trigger functions with SET search_path = ''
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_clear_score_event_team_ref()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.score_events
     SET team_id = NULL
   WHERE team_id = OLD.id
     AND room_id = OLD.room_id;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_validate_quiz_question_options()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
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

    IF pg_catalog.jsonb_typeof(v_correct_answer) <> 'string' THEN
      RAISE EXCEPTION 'Question % (%) requires a single option ID string in correct_answer.',
        v_question_id, v_question_type;
    END IF;

    BEGIN
      v_target_option_id := (v_correct_answer #>> '{}')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Question % correct_answer must be a valid option UUID.', v_question_id;
    END;

    SELECT
      pg_catalog.count(*)::integer,
      pg_catalog.count(*) FILTER (WHERE o.id = v_target_option_id)::integer,
      pg_catalog.count(*) FILTER (WHERE o.is_correct = true)::integer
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

CREATE OR REPLACE FUNCTION public.fn_validate_quiz_question_on_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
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

  IF pg_catalog.jsonb_typeof(NEW.correct_answer) <> 'string' THEN
    RAISE EXCEPTION 'Question % (%) requires a single option ID string in correct_answer.',
      NEW.id, NEW.question_type;
  END IF;

  BEGIN
    v_target_option_id := (NEW.correct_answer #>> '{}')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Question % correct_answer must be a valid option UUID.', NEW.id;
  END;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (WHERE o.id = v_target_option_id)::integer,
    pg_catalog.count(*) FILTER (WHERE o.is_correct = true)::integer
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

-- Hardened BEFORE DELETE trigger for profiles:
-- - Empty search_path with full public.* / pg_catalog.* qualification
-- - Uses FOR NO KEY UPDATE on public.quizzes so referenced quizzes do not
--   block implicit FK FOR KEY SHARE checks from rooms / game_sessions while
--   still blocking concurrent quiz edits; hard-deletes apply only to rows
--   with zero rooms and zero game_sessions.
CREATE OR REPLACE FUNCTION public.fn_prepare_profile_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  -- 1. Lock owned quizzes in deterministic order (non-key lock permits FK checks)
  PERFORM 1
     FROM public.quizzes q
    WHERE q.owner_auth_id = OLD.id
    ORDER BY q.id ASC
    FOR NO KEY UPDATE;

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

-- ----------------------------------------------------------------------------
-- 2. Lock down EXECUTE privileges on all trigger functions
--    Trigger execution by PostgreSQL does not require caller EXECUTE grants.
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.fn_set_updated_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_clear_score_event_team_ref() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_validate_quiz_question_options() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_validate_quiz_question_on_change() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_prepare_profile_deletion() FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Least-privilege table/column grants aligned with RLS_SECURITY_MATRIX.md
--    (Zero RLS policies remain until Sprint 3B.2C; RLS keeps all 14 tables
--     default-deny for authenticated while preventing over-broad SQL GRANTs.)
-- ----------------------------------------------------------------------------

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
FROM PUBLIC, anon, authenticated, service_role;

-- Authenticated clients may read public/scoped tables once RLS policies land in 3B.2C;
-- direct mutations on quizzes/rooms/sessions/scores/answers remain revoked (RPC/server only).
GRANT SELECT ON TABLE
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
  public.player_answers,
  public.player_scores,
  public.score_events
TO authenticated;

-- Profiles allow client updates only on non-privileged UI/identity metadata columns.
-- id, is_anonymous, legacy_guest_teacher_id, created_at, updated_at cannot be directly updated.
GRANT UPDATE (display_name, avatar_emoji, last_role_hint)
  ON TABLE public.profiles
  TO authenticated;

-- session_question_keys stays completely isolated from PUBLIC, anon, and authenticated.
-- service_role retains DML privileges for Edge Functions and server workflows.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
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
TO service_role;

COMMENT ON TABLE public.session_question_keys IS
  'Sprint 3B.2B-1: Default-deny RLS + zero authenticated/anon/PUBLIC grants. Policies land in Sprint 3B.2C; never expose to players or hosts directly.';
