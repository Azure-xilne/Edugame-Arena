-- ============================================================================
-- Sprint 3B.2G — Migration 11: Teacher Assignments & Self-Paced Solo Play (V1)
-- Architecture Basis: Sprint 3B.2F-R1 through R4 (Quick Quiz Individual Solo)
-- Notes:
--   1. Does NOT modify previously applied Migrations 01-10.
--   2. Zero runtime dependency on live multiplayer RPCs or Realtime RLS.
--   3. Enforces R4 parent-to-child lock order across all Solo mutation RPCs:
--      1. profiles -> 2. quizzes -> 2b. quiz_assignments -> [advisory] ->
--      3. rooms -> 4. game_sessions -> 5. session_questions ->
--      6. room_players -> 7. player_scores -> 8b. quiz_assignment_attempts.
--   4. Uses R4 verified SHA-256 get_byte() -> signed bigint conversion with
--      pg_catalog.pg_advisory_xact_lock(bigint) (never text::bit(64) cast).
--   5. Enforces least-privilege EXECUTE grants and strict zero-leak Opsi A rules.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Enum & Tables (quiz_assignments, quiz_assignment_attempts)
-- ----------------------------------------------------------------------------

CREATE TYPE public.assignment_status AS ENUM (
  'active',
  'closed',
  'archived'
);

CREATE TABLE public.quiz_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- ON DELETE CASCADE ensures Migration 08 hard-delete of 0-attempt quizzes on
  -- teacher deletion succeeds cleanly; once >= 1 attempt exists, rooms/sessions
  -- keep quiz_id referenced and Migration 08 soft-archives instead.
  quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  -- Intentionally nullable without a CHECK requiring status = 'archived' so
  -- Migration 06/08 profile deletion triggers (ON DELETE SET NULL) succeed.
  teacher_auth_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assignment_code text NOT NULL UNIQUE,
  title text NOT NULL,
  status public.assignment_status NOT NULL DEFAULT 'active',
  available_from timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  due_at timestamptz,
  max_attempts integer DEFAULT 1,
  settings jsonb NOT NULL DEFAULT '{"enforceQuestionTimer":false,"enableSpeedBonus":false,"enableStreakBonus":true,"shuffleQuestions":false,"shuffleOptions":false}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT quiz_assignments_code_format_chk
    CHECK (assignment_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$'),
  CONSTRAINT quiz_assignments_title_len_chk
    CHECK (char_length(btrim(title)) BETWEEN 3 AND 120),
  CONSTRAINT quiz_assignments_due_after_avail_chk
    CHECK (due_at IS NULL OR due_at > available_from),
  CONSTRAINT quiz_assignments_max_attempts_chk
    CHECK (max_attempts IS NULL OR max_attempts BETWEEN 1 AND 50)
);

CREATE INDEX quiz_assignments_teacher_idx
  ON public.quiz_assignments (teacher_auth_id, created_at DESC);

CREATE INDEX quiz_assignments_quiz_id_idx
  ON public.quiz_assignments (quiz_id);

CREATE TRIGGER trg_quiz_assignments_set_updated_at
  BEFORE UPDATE ON public.quiz_assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

CREATE TABLE public.quiz_assignment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.quiz_assignments(id) ON DELETE CASCADE,
  student_auth_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  room_id uuid NOT NULL UNIQUE REFERENCES public.rooms(id) ON DELETE CASCADE,
  session_id uuid NOT NULL UNIQUE REFERENCES public.game_sessions(id) ON DELETE CASCADE,
  room_player_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  status text NOT NULL DEFAULT 'in_progress',
  nickname text NOT NULL DEFAULT 'Student',
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  completed_at timestamptz,

  CONSTRAINT quiz_assignment_attempts_player_room_fk
    FOREIGN KEY (room_player_id, room_id)
    REFERENCES public.room_players(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT quiz_assignment_attempts_number_pos_chk
    CHECK (attempt_number >= 1),
  CONSTRAINT quiz_assignment_attempts_status_chk
    CHECK (status IN ('in_progress', 'completed', 'expired')),
  CONSTRAINT quiz_assignment_attempts_nickname_format_chk
    CHECK (nickname ~ '^[a-zA-Z0-9 _-]{2,20}$')
);

-- Partial unique indexes guarantee per-student uniqueness while letting multiple
-- anonymized (student_auth_id IS NULL) historical rows coexist safely.
CREATE UNIQUE INDEX quiz_assignment_attempts_student_num_uidx
  ON public.quiz_assignment_attempts (assignment_id, student_auth_id, attempt_number)
  WHERE student_auth_id IS NOT NULL;

CREATE UNIQUE INDEX quiz_assignment_attempts_one_active_uidx
  ON public.quiz_assignment_attempts (assignment_id, student_auth_id)
  WHERE status = 'in_progress' AND student_auth_id IS NOT NULL;

CREATE INDEX quiz_assignment_attempts_student_idx
  ON public.quiz_assignment_attempts (student_auth_id, started_at DESC)
  WHERE student_auth_id IS NOT NULL;

CREATE INDEX quiz_assignment_attempts_assignment_idx
  ON public.quiz_assignment_attempts (assignment_id, started_at DESC);

ALTER TABLE public.quiz_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_assignment_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.quiz_assignments,
  public.quiz_assignment_attempts
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
  public.quiz_assignments,
  public.quiz_assignment_attempts
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.quiz_assignments,
  public.quiz_assignment_attempts
TO service_role;

-- ----------------------------------------------------------------------------
-- 1. Private RLS Helpers & Table Policies (Zero Code Enumeration)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.rls_is_assignment_teacher(p_assignment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_assignment_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.quiz_assignments qa
        WHERE qa.id = p_assignment_id
          AND qa.teacher_auth_id = auth.uid()
     );
$$;

CREATE OR REPLACE FUNCTION private.rls_can_student_read_assigned_quiz(p_assignment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_assignment_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.quiz_assignment_attempts qaa
        WHERE qaa.assignment_id = p_assignment_id
          AND qaa.student_auth_id = auth.uid()
     );
$$;

REVOKE ALL ON FUNCTION private.rls_is_assignment_teacher(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_student_read_assigned_quiz(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.rls_is_assignment_teacher(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_student_read_assigned_quiz(uuid) TO authenticated;

DROP POLICY IF EXISTS quiz_assignments_select_teacher ON public.quiz_assignments;
CREATE POLICY quiz_assignments_select_teacher
  ON public.quiz_assignments
  FOR SELECT
  TO authenticated
  USING (teacher_auth_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS quiz_assignments_select_participant ON public.quiz_assignments;
CREATE POLICY quiz_assignments_select_participant
  ON public.quiz_assignments
  FOR SELECT
  TO authenticated
  USING (private.rls_can_student_read_assigned_quiz(id));

DROP POLICY IF EXISTS quiz_assignment_attempts_select_student ON public.quiz_assignment_attempts;
CREATE POLICY quiz_assignment_attempts_select_student
  ON public.quiz_assignment_attempts
  FOR SELECT
  TO authenticated
  USING (student_auth_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS quiz_assignment_attempts_select_teacher ON public.quiz_assignment_attempts;
CREATE POLICY quiz_assignment_attempts_select_teacher
  ON public.quiz_assignment_attempts
  FOR SELECT
  TO authenticated
  USING (private.rls_is_assignment_teacher(assignment_id));

-- ----------------------------------------------------------------------------
-- 2. Internal Helpers (Zero External EXECUTE Grants)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_generate_assignment_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alphabet CONSTANT text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_code text := '';
  v_i integer;
  v_idx integer;
BEGIN
  FOR v_i IN 0..7 LOOP
    v_idx := (pg_catalog.get_byte(v_bytes, v_i) % 32) + 1;
    v_code := v_code || pg_catalog.substr(v_alphabet, v_idx, 1);
  END LOOP;
  RETURN v_code;
END;
$$;

-- Deterministic R4 advisory lock key conversion using verified extensions.digest +
-- pg_catalog.get_byte() bitwise shifts covering full signed 64-bit bigint range.
CREATE OR REPLACE FUNCTION private.fn_solo_attempt_advisory_key(
  p_assignment_id uuid,
  p_student_auth_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_normalized_pair text;
  v_digest bytea;
BEGIN
  v_normalized_pair :=
    'solo_attempt_v1:' ||
    pg_catalog.lower(p_assignment_id::text) || ':' ||
    pg_catalog.lower(p_student_auth_id::text);

  v_digest := extensions.digest(
    pg_catalog.convert_to(v_normalized_pair, 'UTF8'),
    'sha256'
  );

  RETURN
    (
      CASE
        WHEN (pg_catalog.get_byte(v_digest, 0) & 128) <> 0
          THEN (-(9223372036854775807::bigint) - 1)
        ELSE 0::bigint
      END
    )
    | (((pg_catalog.get_byte(v_digest, 0) & 127)::bigint) << 56)
    | ((pg_catalog.get_byte(v_digest, 1)::bigint) << 48)
    | ((pg_catalog.get_byte(v_digest, 2)::bigint) << 40)
    | ((pg_catalog.get_byte(v_digest, 3)::bigint) << 32)
    | ((pg_catalog.get_byte(v_digest, 4)::bigint) << 24)
    | ((pg_catalog.get_byte(v_digest, 5)::bigint) << 16)
    | ((pg_catalog.get_byte(v_digest, 6)::bigint) << 8)
    | (pg_catalog.get_byte(v_digest, 7)::bigint);
END;
$$;

-- Deterministic scoring helper matching src/game-engine/scoring/index.ts
CREATE OR REPLACE FUNCTION private.fn_calculate_quick_quiz_score(
  p_is_correct boolean,
  p_base_points integer,
  p_time_limit_seconds integer,
  p_response_time_ms integer,
  p_current_streak integer,
  p_enable_speed_bonus boolean,
  p_enable_streak_bonus boolean
)
RETURNS TABLE (
  base_points integer,
  speed_bonus integer,
  streak_bonus integer,
  total_points_awarded integer,
  next_streak integer
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_safe_base integer;
  v_safe_limit_ms integer;
  v_clamped_ms integer;
  v_speed integer;
  v_streak integer;
  v_next_streak integer;
BEGIN
  IF NOT COALESCE(p_is_correct, false) THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0;
    RETURN;
  END IF;

  v_safe_base := GREATEST(0, COALESCE(p_base_points, 0));
  v_safe_limit_ms := GREATEST(1000, COALESCE(p_time_limit_seconds, 20) * 1000);
  v_clamped_ms := LEAST(GREATEST(0, COALESCE(p_response_time_ms, 0)), v_safe_limit_ms);

  v_speed := CASE
    WHEN COALESCE(p_enable_speed_bonus, false) THEN
      pg_catalog.round(
        v_safe_base::numeric * 0.5 * ((v_safe_limit_ms - v_clamped_ms)::numeric / v_safe_limit_ms)
      )::integer
    ELSE 0
  END;

  v_next_streak := GREATEST(0, COALESCE(p_current_streak, 0)) + 1;
  v_streak := CASE
    WHEN COALESCE(p_enable_streak_bonus, false) THEN
      pg_catalog.round(
        v_safe_base::numeric * (LEAST(GREATEST(0, v_next_streak - 1), 5) * 0.1)
      )::integer
    ELSE 0
  END;

  RETURN QUERY SELECT v_safe_base, v_speed, v_streak, (v_safe_base + v_speed + v_streak), v_next_streak;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Teacher Server RPC: create_quiz_assignment (service_role ONLY)
--    Lock order: 1. profiles (FOR KEY SHARE) -> 2. quizzes (FOR SHARE) ->
--                INSERT quiz_assignments
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_quiz_assignment(
  p_actor_auth_id uuid,
  p_quiz_id uuid,
  p_title text DEFAULT NULL,
  p_available_from timestamptz DEFAULT NULL,
  p_due_at timestamptz DEFAULT NULL,
  p_max_attempts integer DEFAULT 1,
  p_settings jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_quiz public.quizzes%ROWTYPE;
  v_question_count integer := 0;
  v_invalid_qtype_count integer := 0;
  v_title text;
  v_available_from timestamptz;
  v_input_settings jsonb;
  v_enforce_timer boolean := false;
  v_enable_speed boolean := false;
  v_enable_streak boolean := true;
  v_shuffle_q boolean := false;
  v_shuffle_o boolean := false;
  v_settings jsonb;
  v_code text;
  v_attempt integer;
  v_constraint_name text;
  v_assignment public.quiz_assignments%ROWTYPE;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_quiz_id IS NULL THEN
    RAISE EXCEPTION 'p_quiz_id is required.' USING ERRCODE = '22023';
  END IF;

  v_input_settings := COALESCE(p_settings, '{}'::jsonb);
  IF pg_catalog.jsonb_typeof(v_input_settings) <> 'object' THEN
    RAISE EXCEPTION 'p_settings must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  IF p_max_attempts IS NOT NULL AND (p_max_attempts < 1 OR p_max_attempts > 50) THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 50 or NULL for unlimited (invalid_max_attempts).'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 2. quizzes FOR SHARE
  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = p_quiz_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quiz % not found (quiz_not_found).', p_quiz_id USING ERRCODE = 'P0002';
  END IF;

  IF v_quiz.owner_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to assign quiz % (not_quiz_owner).', p_quiz_id USING ERRCODE = '42501';
  END IF;

  IF v_quiz.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot assign deleted quiz (quiz_deleted).' USING ERRCODE = 'P0001';
  END IF;

  IF v_quiz.status <> 'ready'::public.quiz_status THEN
    RAISE EXCEPTION 'Quiz must be saved as ready before assigning (quiz_not_ready).' USING ERRCODE = 'P0001';
  END IF;

  IF v_quiz.game_mode <> 'quick-quiz'::public.game_mode THEN
    RAISE EXCEPTION 'Only quick-quiz is supported in Solo V1 (unsupported_game_mode).' USING ERRCODE = '22023';
  END IF;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (
      WHERE qq.question_type NOT IN ('multiple_choice'::public.question_type, 'true_false'::public.question_type)
    )::integer
    INTO v_question_count, v_invalid_qtype_count
    FROM public.quiz_questions qq
   WHERE qq.quiz_id = p_quiz_id;

  IF v_question_count < 1 THEN
    RAISE EXCEPTION 'Quiz must have at least 1 question (quiz_has_no_questions).' USING ERRCODE = '22023';
  END IF;

  IF v_invalid_qtype_count > 0 THEN
    RAISE EXCEPTION 'Solo V1 supports multiple_choice and true_false questions only (unsupported_question_type).'
      USING ERRCODE = '22023';
  END IF;

  v_title := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_title, '')), ''), v_quiz.title);
  IF pg_catalog.char_length(v_title) < 3 OR pg_catalog.char_length(v_title) > 120 THEN
    RAISE EXCEPTION 'Assignment title must be between 3 and 120 characters.' USING ERRCODE = '22023';
  END IF;

  v_available_from := COALESCE(p_available_from, v_now);
  IF p_due_at IS NOT NULL AND p_due_at <= v_available_from THEN
    RAISE EXCEPTION 'due_at must be strictly after available_from (invalid_due_date).' USING ERRCODE = '22023';
  END IF;

  IF (v_input_settings ? 'enforceQuestionTimer')
     AND pg_catalog.jsonb_typeof(v_input_settings->'enforceQuestionTimer') = 'boolean' THEN
    v_enforce_timer := (v_input_settings->>'enforceQuestionTimer')::boolean;
  END IF;
  IF v_enforce_timer
     AND (v_input_settings ? 'enableSpeedBonus')
     AND pg_catalog.jsonb_typeof(v_input_settings->'enableSpeedBonus') = 'boolean' THEN
    v_enable_speed := (v_input_settings->>'enableSpeedBonus')::boolean;
  END IF;
  IF (v_input_settings ? 'enableStreakBonus')
     AND pg_catalog.jsonb_typeof(v_input_settings->'enableStreakBonus') = 'boolean' THEN
    v_enable_streak := (v_input_settings->>'enableStreakBonus')::boolean;
  END IF;
  IF (v_input_settings ? 'shuffleQuestions')
     AND pg_catalog.jsonb_typeof(v_input_settings->'shuffleQuestions') = 'boolean' THEN
    v_shuffle_q := (v_input_settings->>'shuffleQuestions')::boolean;
  END IF;
  IF (v_input_settings ? 'shuffleOptions')
     AND pg_catalog.jsonb_typeof(v_input_settings->'shuffleOptions') = 'boolean' THEN
    v_shuffle_o := (v_input_settings->>'shuffleOptions')::boolean;
  END IF;

  v_settings := pg_catalog.jsonb_build_object(
    'enforceQuestionTimer', v_enforce_timer,
    'enableSpeedBonus', v_enable_speed,
    'enableStreakBonus', v_enable_streak,
    'shuffleQuestions', v_shuffle_q,
    'shuffleOptions', v_shuffle_o
  );

  FOR v_attempt IN 1..10 LOOP
    BEGIN
      v_code := public.fn_generate_assignment_code();

      INSERT INTO public.quiz_assignments (
        quiz_id,
        teacher_auth_id,
        assignment_code,
        title,
        status,
        available_from,
        due_at,
        max_attempts,
        settings,
        created_at,
        updated_at
      )
      VALUES (
        v_quiz.id,
        p_actor_auth_id,
        v_code,
        v_title,
        'active'::public.assignment_status,
        v_available_from,
        p_due_at,
        p_max_attempts,
        v_settings,
        v_now,
        v_now
      )
      RETURNING * INTO v_assignment;

      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'quiz_assignments_assignment_code_key' THEN
        IF v_attempt >= 10 THEN
          RAISE EXCEPTION 'Unable to allocate unique assignment code (assignment_code_allocation_failed).'
            USING ERRCODE = 'P0001';
        END IF;
      ELSE
        RAISE;
      END IF;
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'assignmentId', v_assignment.id,
    'assignmentCode', v_assignment.assignment_code,
    'quizId', v_assignment.quiz_id,
    'teacherAuthId', v_assignment.teacher_auth_id,
    'title', v_assignment.title,
    'status', v_assignment.status,
    'availableFrom', v_assignment.available_from,
    'dueAt', v_assignment.due_at,
    'maxAttempts', v_assignment.max_attempts,
    'settings', v_assignment.settings,
    'questionCount', v_question_count,
    'createdAt', v_assignment.created_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Teacher Server RPC: update_assignment_status (service_role ONLY)
--    Lock order: 1. profiles (FOR KEY SHARE) -> 2. quizzes (FOR SHARE) ->
--                2b. quiz_assignments (FOR UPDATE)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.update_assignment_status(
  p_actor_auth_id uuid,
  p_assignment_id uuid,
  p_status public.assignment_status
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_lookup_quiz_id uuid;
  v_quiz public.quizzes%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_assignment_id IS NULL OR p_status IS NULL THEN
    RAISE EXCEPTION 'p_assignment_id and p_status are required.' USING ERRCODE = '22023';
  END IF;

  -- Unlocked lookup to discover parent quiz_id before acquiring locks top-down
  SELECT qa.quiz_id
    INTO v_lookup_quiz_id
    FROM public.quiz_assignments qa
   WHERE qa.id = p_assignment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock 2. quizzes FOR SHARE
  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = v_lookup_quiz_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock 2b. quiz_assignments FOR UPDATE and revalidate quiz_id pointer
  SELECT *
    INTO v_assignment
    FROM public.quiz_assignments qa
   WHERE qa.id = p_assignment_id
   FOR UPDATE;

  IF NOT FOUND OR v_assignment.quiz_id IS DISTINCT FROM v_quiz.id THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  IF v_assignment.teacher_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to modify assignment % (not_assignment_owner).', p_assignment_id
      USING ERRCODE = '42501';
  END IF;

  IF v_assignment.status = 'archived'::public.assignment_status
     AND p_status <> 'archived'::public.assignment_status THEN
    RAISE EXCEPTION 'Archived assignment cannot be reactivated (assignment_archived).' USING ERRCODE = 'P0001';
  END IF;

  IF v_assignment.status IS DISTINCT FROM p_status THEN
    UPDATE public.quiz_assignments
       SET status = p_status,
           updated_at = v_now
     WHERE id = p_assignment_id
     RETURNING * INTO v_assignment;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'assignmentId', v_assignment.id,
    'assignmentCode', v_assignment.assignment_code,
    'status', v_assignment.status,
    'updatedAt', v_assignment.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Client Read RPC: open_quiz_assignment (authenticated ONLY, auth.uid())
--    Safe code lookup returning metadata + own attempts only (no keys/prompts)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.open_quiz_assignment(p_assignment_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code text;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_quiz public.quizzes%ROWTYPE;
  v_question_count integer := 0;
  v_attempts_used integer := 0;
  v_attempts_remaining integer;
  v_active_attempt jsonb := NULL;
  v_latest_completed jsonb := NULL;
  v_can_start_new boolean := false;
  v_within_window boolean := false;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  v_code := pg_catalog.regexp_replace(
    pg_catalog.upper(pg_catalog.btrim(COALESCE(p_assignment_code, ''))),
    '[^A-Z0-9]',
    '',
    'g'
  );
  IF v_code !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$' THEN
    RAISE EXCEPTION 'Invalid assignment code format (invalid_assignment_code).' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO v_assignment
    FROM public.quiz_assignments qa
   WHERE qa.assignment_code = v_code;

  IF NOT FOUND
     OR v_assignment.teacher_auth_id IS NULL
     OR v_assignment.status = 'archived'::public.assignment_status THEN
    RAISE EXCEPTION 'Assignment not found for code % (assignment_not_found).', v_code USING ERRCODE = 'P0002';
  END IF;

  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = v_assignment.quiz_id;

  IF NOT FOUND OR v_quiz.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Assignment not found for code % (assignment_not_found).', v_code USING ERRCODE = 'P0002';
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_question_count
    FROM public.quiz_questions qq
   WHERE qq.quiz_id = v_quiz.id;

  SELECT pg_catalog.count(*)::integer
    INTO v_attempts_used
    FROM public.quiz_assignment_attempts qaa
   WHERE qaa.assignment_id = v_assignment.id
     AND qaa.student_auth_id = v_uid;

  SELECT pg_catalog.jsonb_build_object(
    'attemptId', qaa.id,
    'sessionId', qaa.session_id,
    'attemptNumber', qaa.attempt_number,
    'startedAt', qaa.started_at
  )
    INTO v_active_attempt
    FROM public.quiz_assignment_attempts qaa
    JOIN public.rooms r ON r.id = qaa.room_id
    JOIN public.game_sessions gs ON gs.id = qaa.session_id
   WHERE qaa.assignment_id = v_assignment.id
     AND qaa.student_auth_id = v_uid
     AND qaa.status = 'in_progress'
     AND r.status <> 'closed'::public.room_status
     AND gs.phase <> 'finished'::public.engine_phase
   LIMIT 1;

  SELECT pg_catalog.jsonb_build_object(
    'attemptId', qaa.id,
    'sessionId', qaa.session_id,
    'attemptNumber', qaa.attempt_number,
    'completedAt', qaa.completed_at,
    'totalScore', ps.total_score,
    'correctCount', ps.correct_count,
    'answeredCount', ps.answered_count
  )
    INTO v_latest_completed
    FROM public.quiz_assignment_attempts qaa
    JOIN public.player_scores ps
      ON ps.session_id = qaa.session_id
     AND ps.room_player_id = qaa.room_player_id
   WHERE qaa.assignment_id = v_assignment.id
     AND qaa.student_auth_id = v_uid
     AND qaa.status = 'completed'
   ORDER BY qaa.attempt_number DESC
   LIMIT 1;

  IF v_assignment.max_attempts IS NOT NULL THEN
    v_attempts_remaining := GREATEST(0, v_assignment.max_attempts - v_attempts_used);
  ELSE
    v_attempts_remaining := NULL;
  END IF;

  v_within_window :=
    v_assignment.status = 'active'::public.assignment_status
    AND v_now >= v_assignment.available_from
    AND (v_assignment.due_at IS NULL OR v_now <= v_assignment.due_at);

  v_can_start_new :=
    v_active_attempt IS NULL
    AND v_within_window
    AND v_quiz.status = 'ready'::public.quiz_status
    AND (v_assignment.max_attempts IS NULL OR v_attempts_used < v_assignment.max_attempts);

  RETURN pg_catalog.jsonb_build_object(
    'assignmentId', v_assignment.id,
    'assignmentCode', v_assignment.assignment_code,
    'title', v_assignment.title,
    'status', v_assignment.status,
    'availableFrom', v_assignment.available_from,
    'dueAt', v_assignment.due_at,
    'isExpired', (v_assignment.due_at IS NOT NULL AND v_now > v_assignment.due_at),
    'maxAttempts', v_assignment.max_attempts,
    'settings', v_assignment.settings,
    'quizTitle', v_quiz.title,
    'subject', v_quiz.subject,
    'gradeLevel', v_quiz.grade_level,
    'questionCount', v_question_count,
    'attemptsUsed', v_attempts_used,
    'attemptsRemaining', v_attempts_remaining,
    'activeAttempt', v_active_attempt,
    'latestCompletedAttempt', v_latest_completed,
    'canStartNewAttempt', v_can_start_new
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Student Server RPC: start_assignment_attempt (service_role ONLY)
--    Lock order: 1. profiles (FOR KEY SHARE) -> 2. quizzes (FOR SHARE) ->
--                2b. quiz_assignments (FOR SHARE) -> pg_advisory_xact_lock ->
--                [Resume] 3. rooms -> 4. game_sessions -> 8b. attempts |
--                [New] INSERT 3 -> 4 -> 5 -> 6 -> 7 -> 8b
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.start_assignment_attempt(
  p_actor_auth_id uuid,
  p_assignment_id uuid,
  p_nickname text DEFAULT 'Student',
  p_avatar_emoji text DEFAULT '🚀'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_nickname text;
  v_avatar text;
  v_lookup_quiz_id uuid;
  v_quiz public.quizzes%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_lock_key bigint;

  v_active_scan record;
  v_room public.rooms%ROWTYPE;
  v_session public.game_sessions%ROWTYPE;
  v_attempt public.quiz_assignment_attempts%ROWTYPE;
  v_question public.session_questions%ROWTYPE;
  v_player public.room_players%ROWTYPE;
  v_score public.player_scores%ROWTYPE;
  v_ans public.player_answers%ROWTYPE;
  v_ev public.score_events%ROWTYPE;
  v_key public.session_question_keys%ROWTYPE;
  v_review jsonb := NULL;
  v_score_json jsonb := NULL;

  v_attempt_count integer := 0;
  v_max_attempt_num integer := 0;
  v_question_count integer := 0;
  v_invalid_qtype_count integer := 0;
  v_enforce_timer boolean := false;
  v_enable_speed boolean := false;
  v_enable_streak boolean := true;
  v_shuffle_q boolean := false;
  v_shuffle_o boolean := false;
  v_config_snapshot jsonb;
  v_room_settings jsonb;

  v_room_code text;
  v_code_try integer;
  v_constraint_name text;
  v_q_rec record;
  v_q_order integer := 0;
  v_public_options jsonb;
  v_new_sq_id uuid;
  v_first_sq public.session_questions%ROWTYPE;
  v_q_closes_at timestamptz;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'p_assignment_id is required.' USING ERRCODE = '22023';
  END IF;

  v_nickname := pg_catalog.btrim(COALESCE(NULLIF(p_nickname, ''), 'Student'));
  IF v_nickname !~ '^[a-zA-Z0-9 _-]{2,20}$' THEN
    RAISE EXCEPTION 'Invalid nickname format (invalid_nickname).' USING ERRCODE = '22023';
  END IF;

  v_avatar := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_avatar_emoji, '')), ''), '🚀');
  IF pg_catalog.char_length(v_avatar) > 8 THEN
    RAISE EXCEPTION 'Avatar emoji must be 8 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  -- Unlocked lookup to resolve quiz_id before acquiring top-down locks
  SELECT qa.quiz_id
    INTO v_lookup_quiz_id
    FROM public.quiz_assignments qa
   WHERE qa.id = p_assignment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock 2. quizzes FOR SHARE
  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = v_lookup_quiz_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock 2b. quiz_assignments FOR SHARE and revalidate quiz_id pointer
  SELECT *
    INTO v_assignment
    FROM public.quiz_assignments qa
   WHERE qa.id = p_assignment_id
   FOR SHARE;

  IF NOT FOUND OR v_assignment.quiz_id IS DISTINCT FROM v_quiz.id THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  IF v_assignment.teacher_auth_id = p_actor_auth_id THEN
    RAISE EXCEPTION 'Teachers cannot start student attempts on their own assignment (teacher_cannot_attempt).'
      USING ERRCODE = '42501';
  END IF;

  -- Per-(assignment, student) serialization using R4 SHA-256 get_byte() -> bigint
  v_lock_key := private.fn_solo_attempt_advisory_key(p_assignment_id, p_actor_auth_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_key);

  -- Refresh clock after potential advisory lock wait
  v_now := pg_catalog.clock_timestamp();

  -- Scan for an existing in_progress attempt inside advisory lock (no 8b lock before 3/4)
  SELECT qaa.id, qaa.room_id, qaa.session_id
    INTO v_active_scan
    FROM public.quiz_assignment_attempts qaa
   WHERE qaa.assignment_id = p_assignment_id
     AND qaa.student_auth_id = p_actor_auth_id
     AND qaa.status = 'in_progress'
   ORDER BY qaa.attempt_number DESC
   LIMIT 1;

  IF FOUND THEN
    -- Resume Branch: lock strictly top-down 3. rooms -> 4. game_sessions -> 8b. attempts
    SELECT *
      INTO v_room
      FROM public.rooms r
     WHERE r.id = v_active_scan.room_id
     FOR UPDATE;

    SELECT *
      INTO v_session
      FROM public.game_sessions gs
     WHERE gs.id = v_active_scan.session_id
     FOR UPDATE;

    SELECT *
      INTO v_attempt
      FROM public.quiz_assignment_attempts qaa
     WHERE qaa.id = v_active_scan.id
     FOR UPDATE;

    IF NOT FOUND
       OR v_attempt.room_id IS DISTINCT FROM v_room.id
       OR v_attempt.session_id IS DISTINCT FROM v_session.id
       OR v_attempt.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
      RAISE EXCEPTION 'Active attempt state is inconsistent (attempt_state_unavailable).' USING ERRCODE = 'P0001';
    END IF;

    -- CRITICAL-01: Persist repaired 'expired' status by returning a structured termination
    -- payload (without RAISE EXCEPTION rollback) if teacher/room/session terminated it.
    IF v_assignment.teacher_auth_id IS NULL
       OR v_room.status = 'closed'::public.room_status
       OR v_session.phase = 'finished'::public.engine_phase THEN
      UPDATE public.quiz_assignment_attempts
         SET status = CASE
               WHEN v_session.phase = 'finished'::public.engine_phase
                    AND v_room.status = 'completed'::public.room_status THEN 'completed'
               ELSE 'expired'
             END,
             completed_at = COALESCE(completed_at, v_now)
       WHERE id = v_attempt.id
       RETURNING * INTO v_attempt;

      IF v_attempt.status = 'expired' THEN
        RETURN pg_catalog.jsonb_build_object(
          'terminated', true,
          'reason', 'attempt_terminated',
          'status', 'expired',
          'attemptId', v_attempt.id,
          'assignmentId', v_attempt.assignment_id,
          'sessionId', v_attempt.session_id,
          'roomId', v_attempt.room_id,
          'attemptNumber', v_attempt.attempt_number,
          'roomStatus', v_room.status,
          'phase', v_session.phase,
          'completedAt', v_attempt.completed_at
        );
      END IF;
    ELSE
      -- Active resumable attempt (even past due_at or if assignment paused!) -> return full state
      SELECT *
        INTO v_question
        FROM public.session_questions sq
       WHERE sq.session_id = v_session.id
         AND sq.order_index = v_session.current_question_index;

      -- MEDIUM-02: Resume payload parity with get_solo_attempt_state during question_review
      IF FOUND AND v_session.phase = 'question_review'::public.engine_phase THEN
        SELECT *
          INTO v_score
          FROM public.player_scores ps
         WHERE ps.session_id = v_session.id
           AND ps.room_player_id = v_attempt.room_player_id;

        SELECT *
          INTO v_ans
          FROM public.player_answers pa
         WHERE pa.session_question_id = v_question.id
           AND pa.room_player_id = v_attempt.room_player_id;

        IF FOUND THEN
          SELECT * INTO v_ev FROM public.score_events se WHERE se.player_answer_id = v_ans.id;
          SELECT * INTO v_key FROM public.session_question_keys sqk WHERE sqk.session_question_id = v_question.id;

          v_review := pg_catalog.jsonb_build_object(
            'submittedAnswer', v_ans.submitted_answer #>> '{}',
            'isCorrect', v_ans.is_correct,
            'correctAnswer', v_key.correct_answer #>> '{}',
            'explanation', v_key.explanation,
            'basePoints', COALESCE(v_ev.base_points, 0),
            'speedBonus', COALESCE(v_ev.speed_bonus, 0),
            'streakBonus', COALESCE(v_ev.streak_bonus, 0),
            'totalPointsAwarded', COALESCE(v_ev.total_points_awarded, 0),
            'responseTimeMs', v_ans.response_time_ms,
            'submittedAt', v_ans.submitted_at
          );
        END IF;

        v_score_json := pg_catalog.jsonb_build_object(
          'totalScore', COALESCE(v_score.total_score, 0),
          'currentStreak', COALESCE(v_score.current_streak, 0),
          'maxStreak', COALESCE(v_score.max_streak, 0),
          'correctCount', COALESCE(v_score.correct_count, 0),
          'answeredCount', COALESCE(v_score.answered_count, 0),
          'averageResponseTimeMs', CASE
            WHEN COALESCE(v_score.answered_count, 0) > 0 THEN
              pg_catalog.round(v_score.total_response_time_ms::numeric / v_score.answered_count)::integer
            ELSE 0
          END
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'terminated', false,
        'attemptId', v_attempt.id,
        'assignmentId', v_attempt.assignment_id,
        'sessionId', v_attempt.session_id,
        'roomId', v_attempt.room_id,
        'attemptNumber', v_attempt.attempt_number,
        'status', v_attempt.status,
        'resumed', true,
        'phase', v_session.phase,
        'roomStatus', v_room.status,
        'currentQuestionIndex', v_session.current_question_index,
        'totalQuestions', v_session.total_questions,
        'configSnapshot', v_session.config_snapshot,
        'question', CASE
          WHEN v_question.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
            'sessionQuestionId', v_question.id,
            'questionIndex', v_question.order_index,
            'questionType', v_question.question_type,
            'prompt', v_question.prompt,
            'publicOptions', v_question.public_options,
            'points', v_question.points,
            'timeLimitSeconds', v_question.time_limit_seconds,
            'mediaUrl', v_question.media_url,
            'startedAt', v_question.started_at,
            'closesAt', v_question.closes_at
          )
          ELSE NULL
        END,
        'review', v_review,
        'score', v_score_json
      );
    END IF;
  END IF;

  -- New Attempt Branch: enforce availability, due_at, quiz compatibility (HIGH-02), & max_attempts
  IF v_assignment.teacher_auth_id IS NULL OR v_quiz.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Assignment is no longer available (assignment_unavailable).' USING ERRCODE = 'P0001';
  END IF;

  IF v_assignment.status <> 'active'::public.assignment_status THEN
    RAISE EXCEPTION 'Assignment is not active (assignment_closed).' USING ERRCODE = 'P0001';
  END IF;

  IF v_now < v_assignment.available_from THEN
    RAISE EXCEPTION 'Assignment is not open yet (assignment_not_open_yet).' USING ERRCODE = 'P0001';
  END IF;

  IF v_assignment.due_at IS NOT NULL AND v_now > v_assignment.due_at THEN
    RAISE EXCEPTION 'Assignment deadline has passed (assignment_expired).' USING ERRCODE = 'P0001';
  END IF;

  IF v_quiz.status <> 'ready'::public.quiz_status THEN
    RAISE EXCEPTION 'Source quiz is no longer ready (quiz_not_ready).' USING ERRCODE = 'P0001';
  END IF;

  -- HIGH-02: Revalidate game_mode & question_type compatibility under 2. quizzes FOR SHARE
  IF v_quiz.game_mode <> 'quick-quiz'::public.game_mode THEN
    RAISE EXCEPTION 'Only quick-quiz is supported in Solo V1 (unsupported_game_mode).' USING ERRCODE = '22023';
  END IF;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (
      WHERE qq.question_type NOT IN ('multiple_choice'::public.question_type, 'true_false'::public.question_type)
    )::integer
    INTO v_question_count, v_invalid_qtype_count
    FROM public.quiz_questions qq
   WHERE qq.quiz_id = v_quiz.id;

  IF v_question_count < 1 THEN
    RAISE EXCEPTION 'Quiz has no questions (quiz_has_no_questions).' USING ERRCODE = '22023';
  END IF;

  IF v_invalid_qtype_count > 0 THEN
    RAISE EXCEPTION 'Solo V1 supports multiple_choice and true_false questions only (unsupported_question_type).'
      USING ERRCODE = '22023';
  END IF;

  SELECT
    pg_catalog.count(*)::integer,
    COALESCE(pg_catalog.max(qaa.attempt_number), 0)::integer
    INTO v_attempt_count, v_max_attempt_num
    FROM public.quiz_assignment_attempts qaa
   WHERE qaa.assignment_id = p_assignment_id
     AND qaa.student_auth_id = p_actor_auth_id;

  IF v_assignment.max_attempts IS NOT NULL AND v_attempt_count >= v_assignment.max_attempts THEN
    RAISE EXCEPTION 'Maximum attempts (%) reached for this assignment (max_attempts_reached).',
      v_assignment.max_attempts USING ERRCODE = 'P0001';
  END IF;

  v_enforce_timer := COALESCE((v_assignment.settings->>'enforceQuestionTimer')::boolean, false);
  v_enable_speed := v_enforce_timer AND COALESCE((v_assignment.settings->>'enableSpeedBonus')::boolean, false);
  v_enable_streak := COALESCE((v_assignment.settings->>'enableStreakBonus')::boolean, true);
  v_shuffle_q := COALESCE((v_assignment.settings->>'shuffleQuestions')::boolean, false);
  v_shuffle_o := COALESCE((v_assignment.settings->>'shuffleOptions')::boolean, false);

  v_room_settings := pg_catalog.jsonb_build_object(
    'playMode', 'solo',
    'assignmentId', v_assignment.id,
    'enforceQuestionTimer', v_enforce_timer,
    'enableSpeedBonus', v_enable_speed,
    'enableStreakBonus', v_enable_streak,
    'shuffleQuestions', v_shuffle_q,
    'shuffleOptions', v_shuffle_o
  );

  v_config_snapshot := v_room_settings || pg_catalog.jsonb_build_object(
    'gameMode', 'quick-quiz',
    'competitionMode', 'individual',
    'quizTitle', v_quiz.title
  );

  -- Strict Top-Down Creation: 3. rooms -> 4. game_sessions -> 5. session_questions/keys ->
  --                         6. room_players -> 7. player_scores -> 8b. quiz_assignment_attempts
  FOR v_code_try IN 1..10 LOOP
    BEGIN
      v_room_code := public.fn_generate_room_code();

      INSERT INTO public.rooms (
        room_code,
        quiz_id,
        host_auth_id,
        game_mode,
        competition_mode,
        status,
        settings,
        is_locked,
        max_players,
        created_at,
        updated_at
      )
      VALUES (
        v_room_code,
        v_quiz.id,
        v_assignment.teacher_auth_id,
        'quick-quiz'::public.game_mode,
        'individual'::public.competition_mode,
        'in_progress'::public.room_status,
        v_room_settings,
        true,
        2,
        v_now,
        v_now
      )
      RETURNING * INTO v_room;

      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'rooms_active_code_uidx' THEN
        IF v_code_try >= 10 THEN
          RAISE EXCEPTION 'Unable to allocate unique room code (room_code_allocation_failed).'
            USING ERRCODE = 'P0001';
        END IF;
      ELSE
        RAISE;
      END IF;
    END;
  END LOOP;

  INSERT INTO public.game_sessions (
    room_id,
    quiz_id,
    host_auth_id,
    game_mode,
    competition_mode,
    phase,
    current_question_index,
    total_questions,
    question_started_at,
    question_closes_at,
    config_snapshot,
    started_at,
    created_at,
    updated_at
  )
  VALUES (
    v_room.id,
    v_quiz.id,
    v_assignment.teacher_auth_id,
    'quick-quiz'::public.game_mode,
    'individual'::public.competition_mode,
    'question_active'::public.engine_phase,
    0,
    v_question_count,
    v_now,
    NULL,
    v_config_snapshot,
    v_now,
    v_now,
    v_now
  )
  RETURNING * INTO v_session;

  -- 5. Snapshot questions (with sanitized public_options) and isolated session_question_keys
  v_q_order := 0;
  FOR v_q_rec IN
    SELECT qq.*
      FROM public.quiz_questions qq
     WHERE qq.quiz_id = v_quiz.id
     ORDER BY
       CASE WHEN v_shuffle_q THEN pg_catalog.random() ELSE 0 END ASC,
       qq.order_index ASC
  LOOP
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', qo.id,
          'label', qo.label
        )
        ORDER BY
          CASE WHEN v_shuffle_o THEN pg_catalog.random() ELSE 0 END ASC,
          qo.order_index ASC
      ),
      '[]'::jsonb
    )
      INTO v_public_options
      FROM public.question_options qo
     WHERE qo.question_id = v_q_rec.id;

    v_q_closes_at := CASE
      WHEN v_q_order = 0 AND v_enforce_timer THEN
        v_now + pg_catalog.make_interval(secs => v_q_rec.time_limit_seconds)
      ELSE NULL
    END;

    INSERT INTO public.session_questions (
      session_id,
      source_question_id,
      order_index,
      question_type,
      prompt,
      public_options,
      points,
      time_limit_seconds,
      media_url,
      metadata,
      started_at,
      closes_at,
      revealed_at
    )
    VALUES (
      v_session.id,
      v_q_rec.id,
      v_q_order,
      v_q_rec.question_type,
      v_q_rec.prompt,
      v_public_options,
      v_q_rec.points,
      v_q_rec.time_limit_seconds,
      v_q_rec.media_url,
      v_q_rec.metadata,
      CASE WHEN v_q_order = 0 THEN v_now ELSE NULL END,
      v_q_closes_at,
      NULL
    )
    RETURNING id INTO v_new_sq_id;

    INSERT INTO public.session_question_keys (
      session_question_id,
      correct_answer,
      explanation
    )
    VALUES (
      v_new_sq_id,
      v_q_rec.correct_answer,
      v_q_rec.explanation
    );

    IF v_q_order = 0 THEN
      SELECT * INTO v_first_sq FROM public.session_questions sq WHERE sq.id = v_new_sq_id;

      IF v_first_sq.closes_at IS NOT NULL THEN
        UPDATE public.game_sessions
           SET question_closes_at = v_first_sq.closes_at
         WHERE id = v_session.id
         RETURNING * INTO v_session;
      END IF;
    END IF;

    v_q_order := v_q_order + 1;
  END LOOP;

  -- 6. Register sole student participant in room_players (NEVER host_auth_id!)
  INSERT INTO public.room_players (
    room_id,
    auth_user_id,
    nickname,
    avatar_emoji,
    is_connected,
    connection_status,
    last_seen_at,
    joined_at,
    left_at
  )
  VALUES (
    v_room.id,
    p_actor_auth_id,
    v_nickname,
    v_avatar,
    true,
    'active'::public.player_connection_status,
    v_now,
    v_now,
    NULL
  )
  RETURNING * INTO v_player;

  -- 7. Initialize single player_scores row
  INSERT INTO public.player_scores (
    session_id,
    room_id,
    room_player_id,
    total_score,
    current_streak,
    max_streak,
    correct_count,
    answered_count,
    total_response_time_ms,
    updated_at
  )
  VALUES (
    v_session.id,
    v_room.id,
    v_player.id,
    0,
    0,
    0,
    0,
    0,
    0,
    v_now
  );

  -- 8b. Insert quiz_assignment_attempts last
  INSERT INTO public.quiz_assignment_attempts (
    assignment_id,
    student_auth_id,
    room_id,
    session_id,
    room_player_id,
    attempt_number,
    status,
    nickname,
    started_at,
    completed_at
  )
  VALUES (
    v_assignment.id,
    p_actor_auth_id,
    v_room.id,
    v_session.id,
    v_player.id,
    v_max_attempt_num + 1,
    'in_progress',
    v_nickname,
    v_now,
    NULL
  )
  RETURNING * INTO v_attempt;

  RETURN pg_catalog.jsonb_build_object(
    'terminated', false,
    'attemptId', v_attempt.id,
    'assignmentId', v_attempt.assignment_id,
    'sessionId', v_attempt.session_id,
    'roomId', v_attempt.room_id,
    'attemptNumber', v_attempt.attempt_number,
    'status', v_attempt.status,
    'resumed', false,
    'phase', v_session.phase,
    'roomStatus', v_room.status,
    'currentQuestionIndex', v_session.current_question_index,
    'totalQuestions', v_session.total_questions,
    'configSnapshot', v_session.config_snapshot,
    'question', pg_catalog.jsonb_build_object(
      'sessionQuestionId', v_first_sq.id,
      'questionIndex', v_first_sq.order_index,
      'questionType', v_first_sq.question_type,
      'prompt', v_first_sq.prompt,
      'publicOptions', v_first_sq.public_options,
      'points', v_first_sq.points,
      'timeLimitSeconds', v_first_sq.time_limit_seconds,
      'mediaUrl', v_first_sq.media_url,
      'startedAt', v_first_sq.started_at,
      'closesAt', v_first_sq.closes_at
    ),
    'review', NULL,
    'score', NULL
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Student Server RPC: submit_solo_answer (service_role ONLY)
--    Lock order (R4): 1. profiles -> 2. quizzes -> 2b. quiz_assignments ->
--                     3. rooms -> 4. game_sessions -> 5. session_questions ->
--                     6. room_players -> 7. player_scores -> 8b. attempts
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_solo_answer(
  p_actor_auth_id uuid,
  p_attempt_id uuid,
  p_session_question_id uuid,
  p_submitted_answer jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_lookup record;
  v_quiz public.quizzes%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_session public.game_sessions%ROWTYPE;
  v_question public.session_questions%ROWTYPE;
  v_player public.room_players%ROWTYPE;
  v_score public.player_scores%ROWTYPE;
  v_attempt public.quiz_assignment_attempts%ROWTYPE;

  v_key public.session_question_keys%ROWTYPE;
  v_existing_ans public.player_answers%ROWTYPE;
  v_existing_ev public.score_events%ROWTYPE;
  v_submitted_opt_uuid uuid;
  v_submitted_opt_text text;
  v_correct_opt_text text;
  v_option_valid boolean := false;

  v_is_correct boolean;
  v_raw_response_ms integer;
  v_clamped_ms integer;
  v_time_limit_ms integer;
  v_enable_speed boolean;
  v_enable_streak boolean;
  v_calc record;
  v_answer_id uuid;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_attempt_id IS NULL OR p_session_question_id IS NULL OR p_submitted_answer IS NULL THEN
    RAISE EXCEPTION 'p_attempt_id, p_session_question_id, and p_submitted_answer are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Validate submitted option UUID string up front
  IF pg_catalog.jsonb_typeof(p_submitted_answer) <> 'string' THEN
    RAISE EXCEPTION 'Submitted answer must be an option ID string (invalid_answer_format).'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_submitted_opt_uuid := (p_submitted_answer #>> '{}')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Submitted answer must be a valid UUID (invalid_answer_format).' USING ERRCODE = '22023';
  END;
  v_submitted_opt_text := v_submitted_opt_uuid::text;

  -- Unlocked lookup for parent discovery + fast ownership reject
  SELECT
    qaa.id AS attempt_id,
    qaa.assignment_id,
    qa.quiz_id,
    qaa.room_id,
    qaa.session_id,
    qaa.room_player_id,
    qaa.student_auth_id
    INTO v_lookup
    FROM public.quiz_assignment_attempts qaa
    JOIN public.quiz_assignments qa ON qa.id = qaa.assignment_id
   WHERE qaa.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found (attempt_not_found).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  IF v_lookup.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to submit answer for attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  -- Strict Top-Down Locks (R4): 2 -> 2b -> 3 -> 4 -> 5 -> 6 -> 7 -> 8b
  SELECT * INTO v_quiz FROM public.quizzes q WHERE q.id = v_lookup.quiz_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_assignment FROM public.quiz_assignments qa WHERE qa.id = v_lookup.assignment_id FOR SHARE;
  IF NOT FOUND OR v_assignment.quiz_id IS DISTINCT FROM v_quiz.id THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_room FROM public.rooms r WHERE r.id = v_lookup.room_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room not found (room_not_found).' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_session FROM public.game_sessions gs WHERE gs.id = v_lookup.session_id FOR UPDATE;
  IF NOT FOUND OR v_session.room_id IS DISTINCT FROM v_room.id THEN
    RAISE EXCEPTION 'Session not found (session_not_found).' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_question FROM public.session_questions sq
   WHERE sq.id = p_session_question_id
     AND sq.session_id = v_session.id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Question % not found in session (session_question_not_found).', p_session_question_id
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_player FROM public.room_players rp
   WHERE rp.id = v_lookup.room_player_id
     AND rp.room_id = v_room.id
   FOR SHARE;
  IF NOT FOUND OR v_player.auth_user_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized for attempt % (not_attempt_owner).', p_attempt_id USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_score FROM public.player_scores ps
   WHERE ps.session_id = v_session.id
     AND ps.room_player_id = v_player.id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player score row missing (score_row_missing).' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_attempt FROM public.quiz_assignment_attempts qaa
   WHERE qaa.id = p_attempt_id
   FOR UPDATE;
  IF NOT FOUND
     OR v_attempt.assignment_id IS DISTINCT FROM v_assignment.id
     OR v_attempt.room_id IS DISTINCT FROM v_room.id
     OR v_attempt.session_id IS DISTINCT FROM v_session.id
     OR v_attempt.room_player_id IS DISTINCT FROM v_player.id
     OR v_attempt.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to submit answer for attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  -- Check option exists in public_options
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(v_question.public_options) AS opt
     WHERE (opt->>'id') = v_submitted_opt_text
  )
    INTO v_option_valid;

  IF NOT v_option_valid THEN
    RAISE EXCEPTION 'Submitted option % does not belong to question % (invalid_answer_format).',
      v_submitted_opt_text, p_session_question_id USING ERRCODE = '22023';
  END IF;

  -- CRITICAL-01 & MEDIUM-01: Check terminated / closed state BEFORE idempotency return
  -- so terminated attempts persist status = 'expired' and return terminated = true
  -- instead of returning accepted = true on a dead/closed session.
  v_now := pg_catalog.clock_timestamp();

  IF v_attempt.status = 'expired'
     OR v_assignment.teacher_auth_id IS NULL
     OR v_room.status = 'closed'::public.room_status
     OR (v_session.phase = 'finished'::public.engine_phase AND v_attempt.status = 'in_progress') THEN
    IF v_attempt.status = 'in_progress' THEN
      UPDATE public.quiz_assignment_attempts
         SET status = 'expired',
             completed_at = COALESCE(completed_at, v_now)
       WHERE id = v_attempt.id
       RETURNING * INTO v_attempt;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'accepted', false,
      'terminated', true,
      'reason', 'attempt_terminated',
      'status', 'expired',
      'attemptId', v_attempt.id,
      'assignmentId', v_attempt.assignment_id,
      'sessionId', v_session.id,
      'sessionQuestionId', v_question.id,
      'roomStatus', v_room.status,
      'phase', v_session.phase,
      'completedAt', v_attempt.completed_at
    );
  END IF;

  -- Fetch answer key (accessible ONLY inside server SECURITY DEFINER)
  SELECT * INTO v_key
    FROM public.session_question_keys sqk
   WHERE sqk.session_question_id = v_question.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Answer key unavailable for question % (invalid_answer_key).', v_question.id
      USING ERRCODE = 'P0001';
  END IF;
  v_correct_opt_text := v_key.correct_answer #>> '{}';

  -- Idempotent retry guard for active (question_review) and legitimately completed attempts
  SELECT * INTO v_existing_ans
    FROM public.player_answers pa
   WHERE pa.session_question_id = v_question.id
     AND pa.room_player_id = v_player.id;

  IF FOUND THEN
    SELECT * INTO v_existing_ev
      FROM public.score_events se
     WHERE se.player_answer_id = v_existing_ans.id;

    RETURN pg_catalog.jsonb_build_object(
      'accepted', true,
      'terminated', false,
      'alreadySubmitted', true,
      'attemptId', v_attempt.id,
      'sessionId', v_session.id,
      'sessionQuestionId', v_question.id,
      'questionIndex', v_question.order_index,
      'phase', v_session.phase,
      'roomStatus', v_room.status,
      'submittedAnswer', v_existing_ans.submitted_answer #>> '{}',
      'isCorrect', v_existing_ans.is_correct,
      'correctAnswer', v_correct_opt_text,
      'explanation', v_key.explanation,
      'basePoints', COALESCE(v_existing_ev.base_points, 0),
      'speedBonus', COALESCE(v_existing_ev.speed_bonus, 0),
      'streakBonus', COALESCE(v_existing_ev.streak_bonus, 0),
      'totalPointsAwarded', COALESCE(v_existing_ev.total_points_awarded, 0),
      'responseTimeMs', v_existing_ans.response_time_ms,
      'submittedAt', v_existing_ans.submitted_at,
      'totalScore', v_score.total_score,
      'currentStreak', v_score.current_streak,
      'maxStreak', v_score.max_streak,
      'correctCount', v_score.correct_count,
      'answeredCount', v_score.answered_count
    );
  END IF;

  IF v_attempt.status <> 'in_progress' THEN
    RAISE EXCEPTION 'Attempt is already completed (attempt_completed).' USING ERRCODE = 'P0001';
  END IF;

  IF v_session.phase <> 'question_active'::public.engine_phase
     OR v_question.order_index <> v_session.current_question_index
     OR v_question.started_at IS NULL
     OR v_question.revealed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Question is not accepting answers (round_closed).' USING ERRCODE = 'P0001';
  END IF;

  -- Post-lock authoritative wall-clock receipt timestamp
  v_now := pg_catalog.clock_timestamp();

  IF v_question.closes_at IS NOT NULL
     AND v_now > v_question.closes_at + interval '500 milliseconds' THEN
    RAISE EXCEPTION 'Question timer deadline expired (deadline_expired).' USING ERRCODE = 'P0001';
  END IF;

  v_time_limit_ms := GREATEST(1000, v_question.time_limit_seconds * 1000);
  v_raw_response_ms := GREATEST(
    0,
    pg_catalog.floor(EXTRACT(EPOCH FROM (v_now - v_question.started_at)) * 1000)::integer
  );

  IF v_question.closes_at IS NOT NULL THEN
    v_clamped_ms := LEAST(v_raw_response_ms, v_time_limit_ms);
  ELSE
    v_clamped_ms := v_raw_response_ms;
  END IF;

  v_is_correct := (v_submitted_opt_text = v_correct_opt_text);

  v_enable_speed :=
    (v_question.closes_at IS NOT NULL)
    AND COALESCE((v_session.config_snapshot->>'enableSpeedBonus')::boolean, false);
  v_enable_streak :=
    COALESCE((v_session.config_snapshot->>'enableStreakBonus')::boolean, true);

  SELECT *
    INTO v_calc
    FROM private.fn_calculate_quick_quiz_score(
      v_is_correct,
      v_question.points,
      v_question.time_limit_seconds,
      v_clamped_ms,
      v_score.current_streak,
      v_enable_speed,
      v_enable_streak
    );

  INSERT INTO public.player_answers (
    session_id,
    room_id,
    session_question_id,
    room_player_id,
    submitted_answer,
    is_correct,
    response_time_ms,
    submitted_at
  )
  VALUES (
    v_session.id,
    v_room.id,
    v_question.id,
    v_player.id,
    pg_catalog.to_jsonb(v_submitted_opt_text),
    v_is_correct,
    v_clamped_ms,
    v_now
  )
  ON CONFLICT (session_question_id, room_player_id) DO NOTHING
  RETURNING id INTO v_answer_id;

  IF v_answer_id IS NULL THEN
    SELECT * INTO v_existing_ans
      FROM public.player_answers pa
     WHERE pa.session_question_id = v_question.id
       AND pa.room_player_id = v_player.id;
    SELECT * INTO v_existing_ev
      FROM public.score_events se
     WHERE se.player_answer_id = v_existing_ans.id;

    RETURN pg_catalog.jsonb_build_object(
      'accepted', true,
      'alreadySubmitted', true,
      'attemptId', v_attempt.id,
      'sessionId', v_session.id,
      'sessionQuestionId', v_question.id,
      'questionIndex', v_question.order_index,
      'phase', v_session.phase,
      'roomStatus', v_room.status,
      'submittedAnswer', v_existing_ans.submitted_answer #>> '{}',
      'isCorrect', v_existing_ans.is_correct,
      'correctAnswer', v_correct_opt_text,
      'explanation', v_key.explanation,
      'basePoints', COALESCE(v_existing_ev.base_points, 0),
      'speedBonus', COALESCE(v_existing_ev.speed_bonus, 0),
      'streakBonus', COALESCE(v_existing_ev.streak_bonus, 0),
      'totalPointsAwarded', COALESCE(v_existing_ev.total_points_awarded, 0),
      'responseTimeMs', v_existing_ans.response_time_ms,
      'submittedAt', v_existing_ans.submitted_at,
      'totalScore', v_score.total_score,
      'currentStreak', v_score.current_streak,
      'maxStreak', v_score.max_streak,
      'correctCount', v_score.correct_count,
      'answeredCount', v_score.answered_count
    );
  END IF;

  INSERT INTO public.score_events (
    session_id,
    room_id,
    player_answer_id,
    room_player_id,
    team_id,
    session_question_id,
    is_correct,
    base_points,
    speed_bonus,
    streak_bonus,
    total_points_awarded,
    response_time_ms,
    created_at
  )
  VALUES (
    v_session.id,
    v_room.id,
    v_answer_id,
    v_player.id,
    NULL,
    v_question.id,
    v_is_correct,
    v_calc.base_points,
    v_calc.speed_bonus,
    v_calc.streak_bonus,
    v_calc.total_points_awarded,
    v_clamped_ms,
    v_now
  );

  UPDATE public.player_scores
     SET total_score = total_score + v_calc.total_points_awarded,
         current_streak = v_calc.next_streak,
         max_streak = GREATEST(max_streak, v_calc.next_streak),
         correct_count = correct_count + CASE WHEN v_is_correct THEN 1 ELSE 0 END,
         answered_count = answered_count + 1,
         total_response_time_ms = total_response_time_ms + v_clamped_ms,
         updated_at = v_now
   WHERE id = v_score.id
   RETURNING * INTO v_score;

  UPDATE public.session_questions
     SET revealed_at = v_now
   WHERE id = v_question.id;

  UPDATE public.game_sessions
     SET phase = 'question_review'::public.engine_phase,
         updated_at = v_now
   WHERE id = v_session.id
   RETURNING * INTO v_session;

  UPDATE public.rooms
     SET status = 'between_questions'::public.room_status,
         updated_at = v_now
   WHERE id = v_room.id
   RETURNING * INTO v_room;

  RETURN pg_catalog.jsonb_build_object(
    'accepted', true,
    'terminated', false,
    'alreadySubmitted', false,
    'attemptId', v_attempt.id,
    'sessionId', v_session.id,
    'sessionQuestionId', v_question.id,
    'questionIndex', v_question.order_index,
    'phase', v_session.phase,
    'roomStatus', v_room.status,
    'submittedAnswer', v_submitted_opt_text,
    'isCorrect', v_is_correct,
    'correctAnswer', v_correct_opt_text,
    'explanation', v_key.explanation,
    'basePoints', v_calc.base_points,
    'speedBonus', v_calc.speed_bonus,
    'streakBonus', v_calc.streak_bonus,
    'totalPointsAwarded', v_calc.total_points_awarded,
    'responseTimeMs', v_clamped_ms,
    'submittedAt', v_now,
    'totalScore', v_score.total_score,
    'currentStreak', v_score.current_streak,
    'maxStreak', v_score.max_streak,
    'correctCount', v_score.correct_count,
    'answeredCount', v_score.answered_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Student Server RPC: advance_solo_question (service_role ONLY)
--    Lock order (R4): 1 -> 2 (FOR SHARE) -> 2b (FOR SHARE) -> 3 (FOR UPDATE) ->
--                     4 (FOR UPDATE) -> 5 (FOR UPDATE) -> 7 (FOR UPDATE) -> 8b (FOR UPDATE)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.advance_solo_question(
  p_actor_auth_id uuid,
  p_attempt_id uuid,
  p_expected_index integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_lookup record;
  v_quiz public.quizzes%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_session public.game_sessions%ROWTYPE;
  v_cur_q public.session_questions%ROWTYPE;
  v_next_q public.session_questions%ROWTYPE;
  v_score public.player_scores%ROWTYPE;
  v_attempt public.quiz_assignment_attempts%ROWTYPE;
  v_next_index integer;
  v_enforce_timer boolean := false;
  v_closes_at timestamptz;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'p_attempt_id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT
    qaa.id AS attempt_id,
    qaa.assignment_id,
    qa.quiz_id,
    qaa.room_id,
    qaa.session_id,
    qaa.student_auth_id
    INTO v_lookup
    FROM public.quiz_assignment_attempts qaa
    JOIN public.quiz_assignments qa ON qa.id = qaa.assignment_id
   WHERE qaa.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found (attempt_not_found).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  IF v_lookup.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to advance attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_quiz FROM public.quizzes q WHERE q.id = v_lookup.quiz_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_assignment FROM public.quiz_assignments qa WHERE qa.id = v_lookup.assignment_id FOR SHARE;
  IF NOT FOUND OR v_assignment.quiz_id IS DISTINCT FROM v_quiz.id THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_room FROM public.rooms r WHERE r.id = v_lookup.room_id FOR UPDATE;
  SELECT * INTO v_session FROM public.game_sessions gs WHERE gs.id = v_lookup.session_id FOR UPDATE;
  IF NOT FOUND OR v_session.room_id IS DISTINCT FROM v_room.id THEN
    RAISE EXCEPTION 'Session not found (session_not_found).' USING ERRCODE = 'P0002';
  END IF;

  -- Lock 5. session_questions (current and target in deterministic order_index ASC)
  SELECT * INTO v_cur_q
    FROM public.session_questions sq
   WHERE sq.session_id = v_session.id
     AND sq.order_index = v_session.current_question_index
   FOR UPDATE;

  IF v_session.current_question_index + 1 < v_session.total_questions THEN
    SELECT * INTO v_next_q
      FROM public.session_questions sq
     WHERE sq.session_id = v_session.id
       AND sq.order_index = v_session.current_question_index + 1
     FOR UPDATE;
  END IF;

  -- Lock 7. player_scores before 8b. attempts (strict R4 lock order) for streak reset on timeout
  SELECT * INTO v_score
    FROM public.player_scores ps
   WHERE ps.session_id = v_session.id
     AND ps.room_id = v_room.id
   FOR UPDATE;

  SELECT * INTO v_attempt
    FROM public.quiz_assignment_attempts qaa
   WHERE qaa.id = p_attempt_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_attempt.assignment_id IS DISTINCT FROM v_assignment.id
     OR v_attempt.room_id IS DISTINCT FROM v_room.id
     OR v_attempt.session_id IS DISTINCT FROM v_session.id
     OR v_attempt.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to advance attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  -- CRITICAL-01: Persist 'expired' status by returning termination payload without exception
  IF v_attempt.status = 'expired'
     OR v_assignment.teacher_auth_id IS NULL
     OR v_room.status = 'closed'::public.room_status
     OR (v_session.phase = 'finished'::public.engine_phase AND v_attempt.status = 'in_progress') THEN
    IF v_attempt.status = 'in_progress' THEN
      UPDATE public.quiz_assignment_attempts
         SET status = 'expired',
             completed_at = COALESCE(completed_at, v_now)
       WHERE id = v_attempt.id
       RETURNING * INTO v_attempt;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'terminated', true,
      'reason', 'attempt_terminated',
      'status', 'expired',
      'attemptId', v_attempt.id,
      'assignmentId', v_attempt.assignment_id,
      'sessionId', v_session.id,
      'roomStatus', v_room.status,
      'phase', v_session.phase,
      'completedAt', v_attempt.completed_at
    );
  END IF;

  -- Idempotent retry when p_expected_index matches previous question
  IF p_expected_index IS NOT NULL
     AND v_attempt.status = 'in_progress'
     AND v_session.phase = 'question_active'::public.engine_phase
     AND v_session.current_question_index = p_expected_index + 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'terminated', false,
      'attemptId', v_attempt.id,
      'sessionId', v_session.id,
      'phase', v_session.phase,
      'roomStatus', v_room.status,
      'currentQuestionIndex', v_session.current_question_index,
      'totalQuestions', v_session.total_questions,
      'alreadyAdvanced', true,
      'question', pg_catalog.jsonb_build_object(
        'sessionQuestionId', v_cur_q.id,
        'questionIndex', v_cur_q.order_index,
        'questionType', v_cur_q.question_type,
        'prompt', v_cur_q.prompt,
        'publicOptions', v_cur_q.public_options,
        'points', v_cur_q.points,
        'timeLimitSeconds', v_cur_q.time_limit_seconds,
        'mediaUrl', v_cur_q.media_url,
        'startedAt', v_cur_q.started_at,
        'closesAt', v_cur_q.closes_at
      )
    );
  END IF;

  IF v_attempt.status <> 'in_progress' THEN
    RAISE EXCEPTION 'Attempt is not in progress (attempt_completed).' USING ERRCODE = 'P0001';
  END IF;

  IF p_expected_index IS NOT NULL AND v_session.current_question_index <> p_expected_index THEN
    RAISE EXCEPTION 'Expected question index %, actual index % (stale_question_index).',
      p_expected_index, v_session.current_question_index USING ERRCODE = 'P0001';
  END IF;

  v_next_index := v_session.current_question_index + 1;
  IF v_next_index >= v_session.total_questions THEN
    RAISE EXCEPTION 'No remaining questions in solo attempt (no_more_questions).' USING ERRCODE = 'P0001';
  END IF;

  -- Allow advancing from question_review, or past timed-out question_active (MEDIUM-03: reset streak)
  IF v_session.phase <> 'question_review'::public.engine_phase THEN
    IF v_session.phase = 'question_active'::public.engine_phase
       AND v_cur_q.closes_at IS NOT NULL
       AND v_now > v_cur_q.closes_at + interval '500 milliseconds' THEN
      UPDATE public.session_questions
         SET revealed_at = COALESCE(revealed_at, v_now)
       WHERE id = v_cur_q.id;

      IF v_score.id IS NOT NULL AND v_score.current_streak <> 0 THEN
        UPDATE public.player_scores
           SET current_streak = 0,
               updated_at = v_now
         WHERE id = v_score.id;
      END IF;
    ELSE
      RAISE EXCEPTION 'Current question must be answered before advancing (answer_required_before_advance).'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_enforce_timer := COALESCE((v_session.config_snapshot->>'enforceQuestionTimer')::boolean, false);
  v_closes_at := CASE
    WHEN v_enforce_timer THEN v_now + pg_catalog.make_interval(secs => v_next_q.time_limit_seconds)
    ELSE NULL
  END;

  UPDATE public.session_questions
     SET started_at = v_now,
         closes_at = v_closes_at
   WHERE id = v_next_q.id
   RETURNING * INTO v_next_q;

  UPDATE public.game_sessions
     SET phase = 'question_active'::public.engine_phase,
         current_question_index = v_next_index,
         question_started_at = v_now,
         question_closes_at = v_closes_at,
         updated_at = v_now
   WHERE id = v_session.id
   RETURNING * INTO v_session;

  UPDATE public.rooms
     SET status = 'in_progress'::public.room_status,
         updated_at = v_now
   WHERE id = v_room.id
   RETURNING * INTO v_room;

  RETURN pg_catalog.jsonb_build_object(
    'terminated', false,
    'attemptId', v_attempt.id,
    'sessionId', v_session.id,
    'phase', v_session.phase,
    'roomStatus', v_room.status,
    'currentQuestionIndex', v_session.current_question_index,
    'totalQuestions', v_session.total_questions,
    'alreadyAdvanced', false,
    'question', pg_catalog.jsonb_build_object(
      'sessionQuestionId', v_next_q.id,
      'questionIndex', v_next_q.order_index,
      'questionType', v_next_q.question_type,
      'prompt', v_next_q.prompt,
      'publicOptions', v_next_q.public_options,
      'points', v_next_q.points,
      'timeLimitSeconds', v_next_q.time_limit_seconds,
      'mediaUrl', v_next_q.media_url,
      'startedAt', v_next_q.started_at,
      'closesAt', v_next_q.closes_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Student Server RPC: complete_solo_attempt (service_role ONLY)
--    Lock order (R4): 1 -> 2 (FOR SHARE) -> 2b (FOR SHARE) -> 3 (FOR UPDATE) ->
--                     4 (FOR UPDATE) -> 5 (FOR UPDATE) -> 7 (FOR UPDATE) -> 8b (FOR UPDATE)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.complete_solo_attempt(
  p_actor_auth_id uuid,
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_lookup record;
  v_quiz public.quizzes%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_session public.game_sessions%ROWTYPE;
  v_last_q public.session_questions%ROWTYPE;
  v_score public.player_scores%ROWTYPE;
  v_attempt public.quiz_assignment_attempts%ROWTYPE;
  v_accuracy numeric;
  v_avg_ms integer;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'p_attempt_id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT
    qaa.id AS attempt_id,
    qaa.assignment_id,
    qa.quiz_id,
    qaa.room_id,
    qaa.session_id,
    qaa.room_player_id,
    qaa.student_auth_id
    INTO v_lookup
    FROM public.quiz_assignment_attempts qaa
    JOIN public.quiz_assignments qa ON qa.id = qaa.assignment_id
   WHERE qaa.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found (attempt_not_found).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  IF v_lookup.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to complete attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_quiz FROM public.quizzes q WHERE q.id = v_lookup.quiz_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_assignment FROM public.quiz_assignments qa WHERE qa.id = v_lookup.assignment_id FOR SHARE;
  IF NOT FOUND OR v_assignment.quiz_id IS DISTINCT FROM v_quiz.id THEN
    RAISE EXCEPTION 'Attempt % unavailable (assignment_unavailable).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_room FROM public.rooms r WHERE r.id = v_lookup.room_id FOR UPDATE;
  SELECT * INTO v_session FROM public.game_sessions gs WHERE gs.id = v_lookup.session_id FOR UPDATE;
  IF NOT FOUND OR v_session.room_id IS DISTINCT FROM v_room.id THEN
    RAISE EXCEPTION 'Session not found (session_not_found).' USING ERRCODE = 'P0002';
  END IF;

  -- Lock 5. final session_question & 7. player_scores before 8b. attempts (strict R4 lock order)
  SELECT * INTO v_last_q
    FROM public.session_questions sq
   WHERE sq.session_id = v_session.id
     AND sq.order_index = v_session.current_question_index
   FOR UPDATE;

  SELECT * INTO v_score
    FROM public.player_scores ps
   WHERE ps.session_id = v_session.id
     AND ps.room_player_id = v_lookup.room_player_id
   FOR UPDATE;

  SELECT * INTO v_attempt FROM public.quiz_assignment_attempts qaa WHERE qaa.id = p_attempt_id FOR UPDATE;
  IF NOT FOUND
     OR v_attempt.assignment_id IS DISTINCT FROM v_assignment.id
     OR v_attempt.room_id IS DISTINCT FROM v_room.id
     OR v_attempt.session_id IS DISTINCT FROM v_session.id
     OR v_attempt.room_player_id IS DISTINCT FROM v_lookup.room_player_id
     OR v_attempt.student_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to complete attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  -- Idempotent retry on legitimately completed attempt
  IF v_attempt.status = 'completed' AND v_session.phase = 'finished'::public.engine_phase THEN
    v_accuracy := CASE
      WHEN v_session.total_questions > 0 THEN
        pg_catalog.round((COALESCE(v_score.correct_count, 0)::numeric / v_session.total_questions) * 100, 1)
      ELSE 0
    END;
    v_avg_ms := CASE
      WHEN COALESCE(v_score.answered_count, 0) > 0 THEN
        pg_catalog.round(v_score.total_response_time_ms::numeric / v_score.answered_count)::integer
      ELSE 0
    END;

    RETURN pg_catalog.jsonb_build_object(
      'terminated', false,
      'attemptId', v_attempt.id,
      'assignmentId', v_attempt.assignment_id,
      'sessionId', v_session.id,
      'status', v_attempt.status,
      'phase', v_session.phase,
      'roomStatus', v_room.status,
      'totalScore', COALESCE(v_score.total_score, 0),
      'correctCount', COALESCE(v_score.correct_count, 0),
      'answeredCount', COALESCE(v_score.answered_count, 0),
      'totalQuestions', v_session.total_questions,
      'maxStreak', COALESCE(v_score.max_streak, 0),
      'accuracyPercent', v_accuracy,
      'averageResponseTimeMs', v_avg_ms,
      'completedAt', v_attempt.completed_at,
      'alreadyCompleted', true
    );
  END IF;

  -- CRITICAL-01: Persist 'expired' status by returning structured termination response
  IF v_attempt.status = 'expired'
     OR v_assignment.teacher_auth_id IS NULL
     OR v_room.status = 'closed'::public.room_status
     OR (v_session.phase = 'finished'::public.engine_phase AND v_attempt.status = 'in_progress') THEN
    IF v_attempt.status = 'in_progress' THEN
      UPDATE public.quiz_assignment_attempts
         SET status = 'expired',
             completed_at = COALESCE(completed_at, v_now)
       WHERE id = v_attempt.id
       RETURNING * INTO v_attempt;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'terminated', true,
      'reason', 'attempt_terminated',
      'status', 'expired',
      'attemptId', v_attempt.id,
      'assignmentId', v_attempt.assignment_id,
      'sessionId', v_session.id,
      'roomStatus', v_room.status,
      'phase', v_session.phase,
      'completedAt', v_attempt.completed_at
    );
  END IF;

  IF v_session.current_question_index <> v_session.total_questions - 1 THEN
    RAISE EXCEPTION 'All questions must be completed before finishing (questions_remaining).'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_session.phase <> 'question_review'::public.engine_phase THEN
    IF v_session.phase = 'question_active'::public.engine_phase
       AND v_last_q.closes_at IS NOT NULL
       AND v_now > v_last_q.closes_at + interval '500 milliseconds' THEN
      UPDATE public.session_questions
         SET revealed_at = COALESCE(revealed_at, v_now)
       WHERE id = v_last_q.id;

      -- MEDIUM-03: Reset streak when unanswered timed final question expires
      IF v_score.id IS NOT NULL AND v_score.current_streak <> 0 THEN
        UPDATE public.player_scores
           SET current_streak = 0,
               updated_at = v_now
         WHERE id = v_score.id
         RETURNING * INTO v_score;
      END IF;
    ELSE
      RAISE EXCEPTION 'Final question must be submitted before completion (answer_required_before_complete).'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.game_sessions
     SET phase = 'finished'::public.engine_phase,
         ended_at = v_now,
         updated_at = v_now
   WHERE id = v_session.id
   RETURNING * INTO v_session;

  UPDATE public.rooms
     SET status = 'completed'::public.room_status,
         updated_at = v_now
   WHERE id = v_room.id
   RETURNING * INTO v_room;

  UPDATE public.quiz_assignment_attempts
     SET status = 'completed',
         completed_at = v_now
   WHERE id = v_attempt.id
   RETURNING * INTO v_attempt;

  v_accuracy := CASE
    WHEN v_session.total_questions > 0 THEN
      pg_catalog.round((COALESCE(v_score.correct_count, 0)::numeric / v_session.total_questions) * 100, 1)
    ELSE 0
  END;
  v_avg_ms := CASE
    WHEN COALESCE(v_score.answered_count, 0) > 0 THEN
      pg_catalog.round(v_score.total_response_time_ms::numeric / v_score.answered_count)::integer
    ELSE 0
  END;

  RETURN pg_catalog.jsonb_build_object(
    'terminated', false,
    'attemptId', v_attempt.id,
    'assignmentId', v_attempt.assignment_id,
    'sessionId', v_session.id,
    'status', v_attempt.status,
    'phase', v_session.phase,
    'roomStatus', v_room.status,
    'totalScore', COALESCE(v_score.total_score, 0),
    'correctCount', COALESCE(v_score.correct_count, 0),
    'answeredCount', COALESCE(v_score.answered_count, 0),
    'totalQuestions', v_session.total_questions,
    'maxStreak', COALESCE(v_score.max_streak, 0),
    'accuracyPercent', v_accuracy,
    'averageResponseTimeMs', v_avg_ms,
    'completedAt', v_attempt.completed_at,
    'alreadyCompleted', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Student Client Read RPC: get_solo_attempt_state (authenticated ONLY)
--     Safe reconnect recovery; never leaks answer keys during question_active
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_solo_attempt_state(p_attempt_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_attempt public.quiz_assignment_attempts%ROWTYPE;
  v_assignment public.quiz_assignments%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_session public.game_sessions%ROWTYPE;
  v_question public.session_questions%ROWTYPE;
  v_score public.player_scores%ROWTYPE;
  v_ans public.player_answers%ROWTYPE;
  v_ev public.score_events%ROWTYPE;
  v_key public.session_question_keys%ROWTYPE;
  v_review jsonb := NULL;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  IF p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'p_attempt_id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_attempt
    FROM public.quiz_assignment_attempts qaa
   WHERE qaa.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt % not found (attempt_not_found).', p_attempt_id USING ERRCODE = 'P0002';
  END IF;

  IF v_attempt.student_auth_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Not authorized to access attempt % (not_attempt_owner).', p_attempt_id
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_assignment FROM public.quiz_assignments qa WHERE qa.id = v_attempt.assignment_id;
  SELECT * INTO v_room FROM public.rooms r WHERE r.id = v_attempt.room_id;
  SELECT * INTO v_session FROM public.game_sessions gs WHERE gs.id = v_attempt.session_id;
  SELECT * INTO v_score
    FROM public.player_scores ps
   WHERE ps.session_id = v_session.id
     AND ps.room_player_id = v_attempt.room_player_id;

  SELECT * INTO v_question
    FROM public.session_questions sq
   WHERE sq.session_id = v_session.id
     AND sq.order_index = v_session.current_question_index;

  -- Only unlock current question's review/keys once phase is question_review (or finished & closed-completed)
  IF FOUND AND v_session.phase IN ('question_review'::public.engine_phase, 'finished'::public.engine_phase)
     AND (v_room.status <> 'closed'::public.room_status OR v_session.phase = 'finished'::public.engine_phase) THEN
    SELECT * INTO v_ans
      FROM public.player_answers pa
     WHERE pa.session_question_id = v_question.id
       AND pa.room_player_id = v_attempt.room_player_id;

    IF FOUND THEN
      SELECT * INTO v_ev
        FROM public.score_events se
       WHERE se.player_answer_id = v_ans.id;
      SELECT * INTO v_key
        FROM public.session_question_keys sqk
       WHERE sqk.session_question_id = v_question.id;

      v_review := pg_catalog.jsonb_build_object(
        'submittedAnswer', v_ans.submitted_answer #>> '{}',
        'isCorrect', v_ans.is_correct,
        'correctAnswer', v_key.correct_answer #>> '{}',
        'explanation', v_key.explanation,
        'basePoints', COALESCE(v_ev.base_points, 0),
        'speedBonus', COALESCE(v_ev.speed_bonus, 0),
        'streakBonus', COALESCE(v_ev.streak_bonus, 0),
        'totalPointsAwarded', COALESCE(v_ev.total_points_awarded, 0),
        'responseTimeMs', v_ans.response_time_ms,
        'submittedAt', v_ans.submitted_at
      );
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'attemptId', v_attempt.id,
    'assignmentId', v_attempt.assignment_id,
    'assignmentTitle', v_assignment.title,
    'sessionId', v_attempt.session_id,
    'attemptNumber', v_attempt.attempt_number,
    'status', CASE
      WHEN v_attempt.status = 'in_progress'
           AND (v_assignment.teacher_auth_id IS NULL OR v_room.status = 'closed'::public.room_status)
        THEN 'expired'
      ELSE v_attempt.status
    END,
    'phase', v_session.phase,
    'roomStatus', v_room.status,
    'currentQuestionIndex', v_session.current_question_index,
    'totalQuestions', v_session.total_questions,
    'configSnapshot', v_session.config_snapshot,
    'startedAt', v_attempt.started_at,
    'completedAt', v_attempt.completed_at,
    'question', CASE
      WHEN v_question.id IS NOT NULL
           AND v_session.phase IN ('question_active'::public.engine_phase, 'question_review'::public.engine_phase)
           AND v_room.status <> 'closed'::public.room_status THEN
        pg_catalog.jsonb_build_object(
          'sessionQuestionId', v_question.id,
          'questionIndex', v_question.order_index,
          'questionType', v_question.question_type,
          'prompt', v_question.prompt,
          'publicOptions', v_question.public_options,
          'points', v_question.points,
          'timeLimitSeconds', v_question.time_limit_seconds,
          'mediaUrl', v_question.media_url,
          'startedAt', v_question.started_at,
          'closesAt', v_question.closes_at
        )
      ELSE NULL
    END,
    'review', v_review,
    'score', CASE
      WHEN v_session.phase IN ('question_review'::public.engine_phase, 'finished'::public.engine_phase)
           AND (v_room.status <> 'closed'::public.room_status OR v_session.phase = 'finished'::public.engine_phase) THEN
        pg_catalog.jsonb_build_object(
          'totalScore', COALESCE(v_score.total_score, 0),
          'currentStreak', COALESCE(v_score.current_streak, 0),
          'maxStreak', COALESCE(v_score.max_streak, 0),
          'correctCount', COALESCE(v_score.correct_count, 0),
          'answeredCount', COALESCE(v_score.answered_count, 0),
          'averageResponseTimeMs', CASE
            WHEN COALESCE(v_score.answered_count, 0) > 0 THEN
              pg_catalog.round(v_score.total_response_time_ms::numeric / v_score.answered_count)::integer
            ELSE 0
          END
        )
      ELSE NULL
    END
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Teacher Client Read RPC: get_assignment_results (authenticated ONLY)
--     Verifies teacher ownership and preserves Opsi A on in-progress attempts
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_assignment_results(p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_assignment public.quiz_assignments%ROWTYPE;
  v_attempts_json jsonb;
  v_total_attempts integer := 0;
  v_completed_attempts integer := 0;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'p_assignment_id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_assignment
    FROM public.quiz_assignments qa
   WHERE qa.id = p_assignment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assignment % not found (assignment_not_found).', p_assignment_id USING ERRCODE = 'P0002';
  END IF;

  IF v_assignment.teacher_auth_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Not authorized to inspect results for assignment % (not_assignment_owner).', p_assignment_id
      USING ERRCODE = '42501';
  END IF;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (WHERE qaa.status = 'completed')::integer,
    COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'attemptId', qaa.id,
          'nickname', qaa.nickname,
          'attemptNumber', qaa.attempt_number,
          'status', qaa.status,
          'phase', gs.phase,
          'currentQuestionIndex', gs.current_question_index,
          'totalQuestions', gs.total_questions,
          'startedAt', qaa.started_at,
          'completedAt', qaa.completed_at,
          'totalScore', CASE
            WHEN qaa.status = 'completed'
                 OR gs.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)
              THEN ps.total_score
            ELSE NULL
          END,
          'correctCount', CASE
            WHEN qaa.status = 'completed'
                 OR gs.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)
              THEN ps.correct_count
            ELSE NULL
          END,
          'answeredCount', CASE
            WHEN qaa.status = 'completed'
                 OR gs.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)
              THEN ps.answered_count
            ELSE NULL
          END,
          'averageResponseTimeMs', CASE
            WHEN (qaa.status = 'completed'
                  OR gs.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase))
                 AND COALESCE(ps.answered_count, 0) > 0
              THEN pg_catalog.round(ps.total_response_time_ms::numeric / ps.answered_count)::integer
            WHEN qaa.status = 'completed'
                 OR gs.phase IN ('question_review'::public.engine_phase, 'leaderboard'::public.engine_phase, 'finished'::public.engine_phase)
              THEN 0
            ELSE NULL
          END
        )
        ORDER BY
          CASE WHEN qaa.status = 'completed' THEN COALESCE(ps.total_score, 0) ELSE -1 END DESC,
          qaa.started_at DESC,
          qaa.id ASC
      ),
      '[]'::jsonb
    )
    INTO v_total_attempts, v_completed_attempts, v_attempts_json
    FROM public.quiz_assignment_attempts qaa
    JOIN public.game_sessions gs ON gs.id = qaa.session_id
    LEFT JOIN public.player_scores ps
      ON ps.session_id = qaa.session_id
     AND ps.room_player_id = qaa.room_player_id
   WHERE qaa.assignment_id = p_assignment_id;

  RETURN pg_catalog.jsonb_build_object(
    'assignmentId', v_assignment.id,
    'assignmentCode', v_assignment.assignment_code,
    'title', v_assignment.title,
    'status', v_assignment.status,
    'availableFrom', v_assignment.available_from,
    'dueAt', v_assignment.due_at,
    'maxAttempts', v_assignment.max_attempts,
    'totalAttempts', v_total_attempts,
    'completedAttempts', v_completed_attempts,
    'attempts', v_attempts_json
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Least-Privilege EXECUTE Grants
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.fn_generate_assignment_code() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.fn_solo_attempt_advisory_key(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.fn_calculate_quick_quiz_score(boolean, integer, integer, integer, integer, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_quiz_assignment(uuid, uuid, text, timestamptz, timestamptz, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.update_assignment_status(uuid, uuid, public.assignment_status) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.open_quiz_assignment(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.start_assignment_attempt(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_solo_answer(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.advance_solo_question(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_solo_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_solo_attempt_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_assignment_results(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Edge Function / server-only RPCs: service_role ONLY
GRANT EXECUTE ON FUNCTION public.create_quiz_assignment(uuid, uuid, text, timestamptz, timestamptz, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_assignment_status(uuid, uuid, public.assignment_status) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_assignment_attempt(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_solo_answer(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.advance_solo_question(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_solo_attempt(uuid, uuid) TO service_role;

-- Client-facing read RPCs: authenticated ONLY
GRANT EXECUTE ON FUNCTION public.open_quiz_assignment(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_solo_attempt_state(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_assignment_results(uuid) TO authenticated;
