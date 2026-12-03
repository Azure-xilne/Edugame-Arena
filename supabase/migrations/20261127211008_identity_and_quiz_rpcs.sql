-- ============================================================================
-- Sprint 3B.2B-2: Identity, Account Deletion & Quiz Authoring RPCs
-- Notes:
--   1. Does NOT modify previously applied migrations 01-07.
--   2. Adds public.profiles.deletion_pending_at (nullable timestamptz) to
--      freeze pending-deletion accounts before auth.admin.deleteUser() runs.
--   3. Declares exactly 8 SECURITY DEFINER functions with SET search_path = ''
--      and explicit schema qualification.
--   4. Applies least-privilege EXECUTE grants (authenticated for user RPCs,
--      service_role ONLY for anonymize_and_prepare_account_deletion).
--   5. Zero RLS policies are created here (scheduled for Sprint 3B.2C).
-- ============================================================================

-- Additive schema safeguard for pending account deletion state
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deletion_pending_at timestamptz;

COMMENT ON COLUMN public.profiles.deletion_pending_at IS
  'Stamped transactionally by anonymize_and_prepare_account_deletion before auth.admin.deleteUser(); blocks new user RPC mutations while deletion is pending.';

-- ----------------------------------------------------------------------------
-- 1. Internal helper: idempotent account data anonymization & cleanup
--    Follows Global Lock Order after profiles (1):
--    2. quizzes (FOR NO KEY UPDATE) -> 3. rooms (FOR UPDATE) ->
--    4. game_sessions (FOR UPDATE) -> 6. room_players (FOR UPDATE)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_anonymize_profile_data(p_auth_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_closed_rooms integer := 0;
  v_finished_sessions integer := 0;
  v_anonymized_players integer := 0;
  v_purged_quizzes integer := 0;
  v_archived_quizzes integer := 0;
BEGIN
  -- 2. Lock owned quizzes in deterministic order (FOR NO KEY UPDATE permits FK checks)
  PERFORM 1
     FROM public.quizzes q
    WHERE q.owner_auth_id = p_auth_user_id
    ORDER BY q.id ASC
    FOR NO KEY UPDATE;

  -- 3. Lock hosted rooms in deterministic order and close non-closed rooms
  PERFORM 1
     FROM public.rooms r
    WHERE r.host_auth_id = p_auth_user_id
    ORDER BY r.id ASC
    FOR UPDATE;

  UPDATE public.rooms
     SET status = 'closed',
         closed_at = COALESCE(closed_at, v_now),
         updated_at = v_now
   WHERE host_auth_id = p_auth_user_id
     AND status <> 'closed';
  GET DIAGNOSTICS v_closed_rooms = ROW_COUNT;

  -- 4. Lock hosted game sessions in deterministic order and finish non-finished sessions
  PERFORM 1
     FROM public.game_sessions gs
    WHERE gs.host_auth_id = p_auth_user_id
    ORDER BY gs.id ASC
    FOR UPDATE;

  UPDATE public.game_sessions
     SET phase = 'finished',
         ended_at = COALESCE(ended_at, v_now),
         updated_at = v_now
   WHERE host_auth_id = p_auth_user_id
     AND phase <> 'finished';
  GET DIAGNOSTICS v_finished_sessions = ROW_COUNT;

  -- 6. Lock player memberships in deterministic order and anonymize without deleting history
  PERFORM 1
     FROM public.room_players rp
    WHERE rp.auth_user_id = p_auth_user_id
    ORDER BY rp.id ASC
    FOR UPDATE;

  UPDATE public.room_players
     SET auth_user_id = NULL,
         is_connected = false,
         connection_status = 'disconnected'
   WHERE auth_user_id = p_auth_user_id;
  GET DIAGNOSTICS v_anonymized_players = ROW_COUNT;

  -- Hard-delete quizzes ONLY when unreferenced by BOTH rooms and game_sessions
  DELETE FROM public.quizzes q
   WHERE q.owner_auth_id = p_auth_user_id
     AND NOT EXISTS (SELECT 1 FROM public.rooms r WHERE r.quiz_id = q.id)
     AND NOT EXISTS (SELECT 1 FROM public.game_sessions gs WHERE gs.quiz_id = q.id);
  GET DIAGNOSTICS v_purged_quizzes = ROW_COUNT;

  -- Soft-delete & anonymize quizzes still referenced by rooms or game_sessions
  UPDATE public.quizzes
     SET deleted_at = COALESCE(deleted_at, v_now),
         status = 'archived',
         owner_auth_id = NULL,
         updated_at = v_now
   WHERE owner_auth_id = p_auth_user_id;
  GET DIAGNOSTICS v_archived_quizzes = ROW_COUNT;

  -- Nullify host_auth_id on closed rooms and finished sessions
  UPDATE public.rooms
     SET host_auth_id = NULL,
         updated_at = v_now
   WHERE host_auth_id = p_auth_user_id;

  UPDATE public.game_sessions
     SET host_auth_id = NULL,
         updated_at = v_now
   WHERE host_auth_id = p_auth_user_id;

  RETURN pg_catalog.jsonb_build_object(
    'closedRoomsCount', v_closed_rooms,
    'finishedSessionsCount', v_finished_sessions,
    'anonymizedPlayerRowsCount', v_anonymized_players,
    'purgedQuizzesCount', v_purged_quizzes,
    'archivedQuizzesCount', v_archived_quizzes
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Refactored trigger function: BEFORE DELETE ON public.profiles
--    Delegates cleanly to fn_anonymize_profile_data(OLD.id); idempotent no-op
--    when anonymize_and_prepare_account_deletion() already ran first.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_prepare_profile_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.fn_anonymize_profile_data(OLD.id);
  RETURN OLD;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Server-only RPC: prepare account deletion with pending state & 40P01 retry
--    Must be invoked as a standalone top-level RPC transaction (0 outer locks)
--    so subtransaction rollback on SQLSTATE 40P01 releases all locks & DML.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.anonymize_and_prepare_account_deletion(
  p_auth_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_attempt integer := 0;
  v_now timestamptz;
  v_pending_at timestamptz;
  v_metrics jsonb;
  v_found boolean := false;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'p_auth_user_id is required.' USING ERRCODE = '22023';
  END IF;

  FOR v_attempt IN 1..3 LOOP
    BEGIN
      v_now := pg_catalog.clock_timestamp();
      v_found := false;
      v_pending_at := NULL;

      -- 1. Lock profile inside subtransaction retry boundary
      PERFORM 1
         FROM public.profiles p
        WHERE p.id = p_auth_user_id
        FOR UPDATE;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'authUserId', p_auth_user_id,
          'status', 'not_found',
          'deletionPendingAt', NULL,
          'closedRoomsCount', 0,
          'finishedSessionsCount', 0,
          'anonymizedPlayerRowsCount', 0,
          'purgedQuizzesCount', 0,
          'archivedQuizzesCount', 0,
          'attempts', v_attempt
        );
      END IF;

      v_found := true;

      UPDATE public.profiles
         SET deletion_pending_at = COALESCE(deletion_pending_at, v_now),
             updated_at = v_now
       WHERE id = p_auth_user_id
       RETURNING deletion_pending_at INTO v_pending_at;

      v_metrics := public.fn_anonymize_profile_data(p_auth_user_id);

      RETURN v_metrics || pg_catalog.jsonb_build_object(
        'authUserId', p_auth_user_id,
        'status', 'prepared',
        'deletionPendingAt', v_pending_at,
        'attempts', v_attempt
      );
    EXCEPTION WHEN SQLSTATE '40P01' THEN
      IF v_attempt >= 3 THEN
        RAISE;
      END IF;
      PERFORM pg_catalog.pg_sleep(0.02 * v_attempt);
    END;
  END LOOP;

  RAISE EXCEPTION 'Unexpected retry loop termination.' USING ERRCODE = 'P0001';
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Client RPC: upsert_my_profile
--    Synchronizes is_anonymous directly from auth.users; rejects accounts with
--    deletion_pending_at IS NOT NULL.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.upsert_my_profile(
  p_display_name text DEFAULT NULL,
  p_avatar_emoji text DEFAULT NULL,
  p_last_role_hint public.user_role_hint DEFAULT NULL,
  p_legacy_guest_teacher_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_is_anonymous boolean;
  v_display_name text;
  v_avatar_emoji text;
  v_legacy_id text;
  v_existing public.profiles%ROWTYPE;
  v_has_profile boolean := false;
  v_result public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(u.is_anonymous, true)
    INTO v_is_anonymous
    FROM auth.users u
   WHERE u.id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authenticated user record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF p_display_name IS NOT NULL THEN
    v_display_name := NULLIF(pg_catalog.btrim(p_display_name), '');
    IF v_display_name IS NOT NULL AND (
      pg_catalog.char_length(v_display_name) < 2
      OR pg_catalog.char_length(v_display_name) > 32
    ) THEN
      RAISE EXCEPTION 'Display name must be between 2 and 32 characters.' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_avatar_emoji IS NOT NULL THEN
    v_avatar_emoji := pg_catalog.btrim(p_avatar_emoji);
    IF pg_catalog.char_length(v_avatar_emoji) > 8 THEN
      RAISE EXCEPTION 'Avatar emoji must be 8 characters or fewer.' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_legacy_guest_teacher_id IS NOT NULL THEN
    v_legacy_id := NULLIF(pg_catalog.btrim(p_legacy_guest_teacher_id), '');
    IF v_legacy_id IS NOT NULL AND v_legacy_id !~ '^gt_[a-zA-Z0-9_-]{4,100}$' THEN
      RAISE EXCEPTION 'Invalid legacy guest teacher identifier format.' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Lock caller profile row (1. profiles) if it exists
  SELECT *
    INTO v_existing
    FROM public.profiles p
   WHERE p.id = v_uid
   FOR UPDATE;
  v_has_profile := FOUND;

  IF v_has_profile AND v_existing.deletion_pending_at IS NOT NULL THEN
    RAISE EXCEPTION 'Account deletion is pending (account_deletion_pending).' USING ERRCODE = '42501';
  END IF;

  IF v_legacy_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.profiles p
     WHERE p.legacy_guest_teacher_id = v_legacy_id
       AND p.id <> v_uid
  ) THEN
    RAISE EXCEPTION 'Legacy guest teacher ID is already linked to another profile (legacy_teacher_already_claimed).'
      USING ERRCODE = '23505';
  END IF;

  IF NOT v_has_profile THEN
    INSERT INTO public.profiles (
      id,
      is_anonymous,
      last_role_hint,
      display_name,
      avatar_emoji,
      legacy_guest_teacher_id,
      created_at,
      updated_at
    )
    VALUES (
      v_uid,
      v_is_anonymous,
      COALESCE(p_last_role_hint, 'guest_player'::public.user_role_hint),
      COALESCE(v_display_name, 'Guest'),
      CASE WHEN p_avatar_emoji IS NULL THEN '🎓' ELSE NULLIF(v_avatar_emoji, '') END,
      v_legacy_id,
      v_now,
      v_now
    )
    RETURNING * INTO v_result;
  ELSE
    UPDATE public.profiles
       SET is_anonymous = v_is_anonymous,
           last_role_hint = COALESCE(p_last_role_hint, last_role_hint),
           display_name = COALESCE(v_display_name, display_name),
           avatar_emoji = CASE
             WHEN p_avatar_emoji IS NULL THEN avatar_emoji
             ELSE NULLIF(v_avatar_emoji, '')
           END,
           legacy_guest_teacher_id = COALESCE(legacy_guest_teacher_id, v_legacy_id),
           updated_at = v_now
     WHERE id = v_uid
     RETURNING * INTO v_result;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_result.id,
    'isAnonymous', v_result.is_anonymous,
    'lastRoleHint', v_result.last_role_hint,
    'displayName', v_result.display_name,
    'avatarEmoji', v_result.avatar_emoji,
    'legacyGuestTeacherId', v_result.legacy_guest_teacher_id,
    'deletionPendingAt', v_result.deletion_pending_at,
    'createdAt', v_result.created_at,
    'updatedAt', v_result.updated_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Internal helper: validates all 6 QuestionType variants, remaps temporary
--    IDs -> server UUIDs, enforces canonical correct_answer -> is_correct sync,
--    and persists quizzes / quiz_questions / question_options atomically.
--    Note: Caller must hold lock on 1. profiles (and 2. quizzes if updating).
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_upsert_quiz_contents(
  p_owner_auth_id uuid,
  p_quiz_id uuid,
  p_quiz_payload jsonb,
  p_legacy_local_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_title text;
  v_description text;
  v_subject text;
  v_grade_level_raw text;
  v_grade_level public.grade_level;
  v_game_mode_raw text;
  v_game_mode public.game_mode;
  v_comp_mode_raw text;
  v_comp_mode public.competition_mode;
  v_status_raw text;
  v_status public.quiz_status;
  v_mode_config jsonb;
  v_questions jsonb;
  v_question_count integer;

  v_q_idx integer;
  v_q_item jsonb;
  v_q_id uuid;
  v_raw_q_id text;
  v_q_type_raw text;
  v_q_type public.question_type;
  v_prompt text;
  v_explanation text;
  v_points integer;
  v_time_limit integer;
  v_media_url text;
  v_metadata jsonb;
  v_options jsonb;
  v_opt_count integer;
  v_raw_correct jsonb;
  v_canonical_correct jsonb;

  v_opt_idx integer;
  v_opt_item jsonb;
  v_raw_opt_id text;
  v_opt_id uuid;
  v_opt_label text;
  v_opt_metadata jsonb;
  v_opt_map jsonb;
  v_opt_uuids uuid[];
  v_opt_labels text[];
  v_opt_metas jsonb[];
  v_kept_question_ids uuid[] := ARRAY[]::uuid[];

  v_target_opt_text text;
  v_target_opt_uuid uuid;
  v_sa_item jsonb;
  v_sa_val text;
  v_sa_arr jsonb;
  v_seq_item jsonb;
  v_ord_elem text;
  v_ord_seen uuid[];
  v_ord_arr jsonb;
  v_match_key text;
  v_match_val jsonb;
  v_match_obj jsonb;
  v_match_arr jsonb;
  v_match_item jsonb;
  v_left_raw text;
  v_right_raw text;
  v_left_uuid uuid;
  v_right_uuid uuid;
  v_match_seen_left text[];

  v_is_existing_quiz boolean := false;
  v_quiz_row public.quizzes%ROWTYPE;
  v_questions_out jsonb;
BEGIN
  IF p_quiz_payload IS NULL OR pg_catalog.jsonb_typeof(p_quiz_payload) <> 'object' THEN
    RAISE EXCEPTION 'Quiz payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  v_title := pg_catalog.btrim(COALESCE(p_quiz_payload->>'title', ''));
  IF pg_catalog.char_length(v_title) < 3 OR pg_catalog.char_length(v_title) > 120 THEN
    RAISE EXCEPTION 'Quiz title must be between 3 and 120 characters.' USING ERRCODE = '22023';
  END IF;

  v_description := COALESCE(p_quiz_payload->>'description', '');
  IF pg_catalog.char_length(v_description) > 500 THEN
    RAISE EXCEPTION 'Quiz description must be 500 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  v_subject := pg_catalog.btrim(COALESCE(p_quiz_payload->>'subject', ''));
  IF pg_catalog.char_length(v_subject) < 2 OR pg_catalog.char_length(v_subject) > 60 THEN
    RAISE EXCEPTION 'Quiz subject must be between 2 and 60 characters.' USING ERRCODE = '22023';
  END IF;

  v_grade_level_raw := NULLIF(pg_catalog.btrim(COALESCE(p_quiz_payload->>'gradeLevel', '')), '');
  IF v_grade_level_raw IS NULL THEN
    RAISE EXCEPTION 'Quiz gradeLevel is required.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_grade_level := v_grade_level_raw::public.grade_level;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid gradeLevel: %', v_grade_level_raw USING ERRCODE = '22023';
  END;

  v_game_mode_raw := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_quiz_payload->>'gameMode', '')), ''), 'quick-quiz');
  BEGIN
    v_game_mode := v_game_mode_raw::public.game_mode;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid gameMode: %', v_game_mode_raw USING ERRCODE = '22023';
  END;

  v_comp_mode_raw := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_quiz_payload->>'competitionMode', '')), ''), 'individual');
  BEGIN
    v_comp_mode := v_comp_mode_raw::public.competition_mode;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid competitionMode: %', v_comp_mode_raw USING ERRCODE = '22023';
  END;

  v_status_raw := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_quiz_payload->>'status', '')), ''), 'draft');
  IF v_status_raw NOT IN ('draft', 'ready') THEN
    RAISE EXCEPTION 'Quiz status via save/import must be draft or ready (got %).', v_status_raw USING ERRCODE = '22023';
  END IF;
  v_status := v_status_raw::public.quiz_status;

  v_mode_config := COALESCE(p_quiz_payload->'modeConfig', '{}'::jsonb);
  IF pg_catalog.jsonb_typeof(v_mode_config) <> 'object' THEN
    RAISE EXCEPTION 'modeConfig must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  v_questions := p_quiz_payload->'questions';
  IF v_questions IS NULL OR pg_catalog.jsonb_typeof(v_questions) <> 'array' THEN
    RAISE EXCEPTION 'Quiz questions must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  v_question_count := pg_catalog.jsonb_array_length(v_questions);
  IF v_question_count < 1 OR v_question_count > 50 THEN
    RAISE EXCEPTION 'Quiz must contain between 1 and 50 questions (got %).', v_question_count USING ERRCODE = '22023';
  END IF;

  -- Insert or update parent quiz row (2. quizzes)
  SELECT EXISTS (SELECT 1 FROM public.quizzes q WHERE q.id = p_quiz_id)
    INTO v_is_existing_quiz;

  IF NOT v_is_existing_quiz THEN
    INSERT INTO public.quizzes (
      id,
      owner_auth_id,
      legacy_local_id,
      title,
      description,
      subject,
      grade_level,
      game_mode,
      default_competition_mode,
      status,
      mode_config,
      created_at,
      updated_at
    )
    VALUES (
      p_quiz_id,
      p_owner_auth_id,
      p_legacy_local_id,
      v_title,
      v_description,
      v_subject,
      v_grade_level,
      v_game_mode,
      v_comp_mode,
      v_status,
      v_mode_config,
      v_now,
      v_now
    )
    RETURNING * INTO v_quiz_row;
  ELSE
    UPDATE public.quizzes
       SET title = v_title,
           description = v_description,
           subject = v_subject,
           grade_level = v_grade_level,
           game_mode = v_game_mode,
           default_competition_mode = v_comp_mode,
           status = v_status,
           mode_config = v_mode_config,
           updated_at = v_now
     WHERE id = p_quiz_id
     RETURNING * INTO v_quiz_row;
  END IF;

  -- First pass: determine kept question IDs cleanly before deleting removed questions
  FOR v_q_idx IN 0..(v_question_count - 1) LOOP
    v_q_item := v_questions -> v_q_idx;
    IF pg_catalog.jsonb_typeof(v_q_item) <> 'object' THEN
      RAISE EXCEPTION 'Question at index % must be a JSON object.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_raw_q_id := NULLIF(pg_catalog.btrim(COALESCE(v_q_item->>'id', '')), '');
    v_q_id := NULL;
    IF v_raw_q_id IS NOT NULL AND v_is_existing_quiz THEN
      BEGIN
        IF EXISTS (
          SELECT 1
            FROM public.quiz_questions qq
           WHERE qq.id = v_raw_q_id::uuid
             AND qq.quiz_id = p_quiz_id
        ) AND NOT (v_raw_q_id::uuid = ANY (v_kept_question_ids)) THEN
          v_q_id := v_raw_q_id::uuid;
        END IF;
      EXCEPTION WHEN invalid_text_representation THEN
        v_q_id := NULL;
      END;
    END IF;

    IF v_q_id IS NULL THEN
      v_q_id := pg_catalog.gen_random_uuid();
    END IF;

    v_kept_question_ids := pg_catalog.array_append(v_kept_question_ids, v_q_id);
  END LOOP;

  IF v_is_existing_quiz THEN
    DELETE FROM public.quiz_questions qq
     WHERE qq.quiz_id = p_quiz_id
       AND NOT (qq.id = ANY (v_kept_question_ids));
  END IF;

  -- Second pass: validate each question, remap options, upsert question + options
  FOR v_q_idx IN 0..(v_question_count - 1) LOOP
    v_q_item := v_questions -> v_q_idx;
    v_q_id := v_kept_question_ids[v_q_idx + 1];

    v_q_type_raw := NULLIF(pg_catalog.btrim(COALESCE(v_q_item->>'type', v_q_item->>'questionType', '')), '');
    IF v_q_type_raw IS NULL THEN
      RAISE EXCEPTION 'Question % type is required.', v_q_idx USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_q_type := v_q_type_raw::public.question_type;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid question type at index %: %', v_q_idx, v_q_type_raw USING ERRCODE = '22023';
    END;

    v_prompt := pg_catalog.btrim(COALESCE(v_q_item->>'prompt', ''));
    IF pg_catalog.char_length(v_prompt) < 3 OR pg_catalog.char_length(v_prompt) > 300 THEN
      RAISE EXCEPTION 'Question % prompt must be between 3 and 300 characters.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_explanation := NULLIF(pg_catalog.btrim(COALESCE(v_q_item->>'explanation', '')), '');
    IF v_explanation IS NOT NULL AND pg_catalog.char_length(v_explanation) > 400 THEN
      RAISE EXCEPTION 'Question % explanation must be 400 characters or fewer.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_points := COALESCE((v_q_item->>'points')::integer, 1000);
    IF v_points < 100 OR v_points > 5000 THEN
      RAISE EXCEPTION 'Question % points must be between 100 and 5000.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_time_limit := COALESCE((v_q_item->>'timeLimitSeconds')::integer, 20);
    IF v_time_limit < 5 OR v_time_limit > 120 THEN
      RAISE EXCEPTION 'Question % timeLimitSeconds must be between 5 and 120.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_media_url := NULLIF(pg_catalog.btrim(COALESCE(v_q_item->>'mediaUrl', '')), '');
    IF v_media_url IS NOT NULL AND v_media_url !~ '^https?://' THEN
      RAISE EXCEPTION 'Question % mediaUrl must start with http:// or https://.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_metadata := COALESCE(v_q_item->'metadata', '{}'::jsonb);
    IF pg_catalog.jsonb_typeof(v_metadata) <> 'object' THEN
      RAISE EXCEPTION 'Question % metadata must be a JSON object.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_options := COALESCE(v_q_item->'options', '[]'::jsonb);
    IF pg_catalog.jsonb_typeof(v_options) <> 'array' THEN
      RAISE EXCEPTION 'Question % options must be a JSON array.', v_q_idx USING ERRCODE = '22023';
    END IF;
    v_opt_count := pg_catalog.jsonb_array_length(v_options);

    v_opt_map := '{}'::jsonb;
    v_opt_uuids := ARRAY[]::uuid[];
    v_opt_labels := ARRAY[]::text[];
    v_opt_metas := ARRAY[]::jsonb[];

    FOR v_opt_idx IN 0..(v_opt_count - 1) LOOP
      v_opt_item := v_options -> v_opt_idx;
      IF pg_catalog.jsonb_typeof(v_opt_item) <> 'object' THEN
        RAISE EXCEPTION 'Question % option % must be a JSON object.', v_q_idx, v_opt_idx USING ERRCODE = '22023';
      END IF;

      v_raw_opt_id := NULLIF(pg_catalog.btrim(COALESCE(v_opt_item->>'id', '')), '');
      IF v_raw_opt_id IS NOT NULL AND (v_opt_map ->> v_raw_opt_id) IS NOT NULL THEN
        RAISE EXCEPTION 'Question % has duplicate option ID %.', v_q_idx, v_raw_opt_id USING ERRCODE = '22023';
      END IF;

      v_opt_label := pg_catalog.btrim(COALESCE(v_opt_item->>'label', ''));
      IF pg_catalog.char_length(v_opt_label) < 1 OR pg_catalog.char_length(v_opt_label) > 160 THEN
        RAISE EXCEPTION 'Question % option % label must be between 1 and 160 characters.', v_q_idx, v_opt_idx USING ERRCODE = '22023';
      END IF;

      v_opt_metadata := COALESCE(v_opt_item->'optionMetadata', '{}'::jsonb);
      IF pg_catalog.jsonb_typeof(v_opt_metadata) <> 'object' THEN
        RAISE EXCEPTION 'Question % option % optionMetadata must be a JSON object.', v_q_idx, v_opt_idx USING ERRCODE = '22023';
      END IF;

      v_opt_id := NULL;
      IF v_raw_opt_id IS NOT NULL AND v_is_existing_quiz THEN
        BEGIN
          IF EXISTS (
            SELECT 1
              FROM public.question_options qo
             WHERE qo.id = v_raw_opt_id::uuid
               AND qo.question_id = v_q_id
          ) AND NOT (v_raw_opt_id::uuid = ANY (v_opt_uuids)) THEN
            v_opt_id := v_raw_opt_id::uuid;
          END IF;
        EXCEPTION WHEN invalid_text_representation THEN
          v_opt_id := NULL;
        END;
      END IF;

      IF v_opt_id IS NULL THEN
        v_opt_id := pg_catalog.gen_random_uuid();
      END IF;

      IF v_raw_opt_id IS NOT NULL THEN
        v_opt_map := v_opt_map || pg_catalog.jsonb_build_object(v_raw_opt_id, v_opt_id::text);
      END IF;
      v_opt_map := v_opt_map || pg_catalog.jsonb_build_object(v_opt_id::text, v_opt_id::text);

      v_opt_uuids := pg_catalog.array_append(v_opt_uuids, v_opt_id);
      v_opt_labels := pg_catalog.array_append(v_opt_labels, v_opt_label);
      v_opt_metas := pg_catalog.array_append(v_opt_metas, v_opt_metadata);
    END LOOP;

    -- Canonical validation across all 6 QuestionType variants
    v_raw_correct := v_q_item->'correctAnswer';
    IF v_raw_correct IS NULL OR pg_catalog.jsonb_typeof(v_raw_correct) = 'null' THEN
      RAISE EXCEPTION 'Question % requires correctAnswer.', v_q_idx USING ERRCODE = '22023';
    END IF;

    v_target_opt_uuid := NULL;

    IF v_q_type = 'multiple_choice' THEN
      IF v_opt_count < 2 OR v_opt_count > 6 THEN
        RAISE EXCEPTION 'Multiple choice question % must have between 2 and 6 options.', v_q_idx USING ERRCODE = '22023';
      END IF;
      IF pg_catalog.jsonb_typeof(v_raw_correct) <> 'string' THEN
        RAISE EXCEPTION 'Multiple choice question % correctAnswer must be a single option ID string.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_target_opt_text := v_opt_map ->> (v_raw_correct #>> '{}');
      IF v_target_opt_text IS NULL THEN
        RAISE EXCEPTION 'Multiple choice question % correctAnswer does not match any child option.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_target_opt_uuid := v_target_opt_text::uuid;
      v_canonical_correct := pg_catalog.to_jsonb(v_target_opt_uuid::text);

    ELSIF v_q_type = 'true_false' THEN
      IF v_opt_count <> 2 THEN
        RAISE EXCEPTION 'True/False question % must have exactly 2 options.', v_q_idx USING ERRCODE = '22023';
      END IF;
      IF pg_catalog.jsonb_typeof(v_raw_correct) <> 'string' THEN
        RAISE EXCEPTION 'True/False question % correctAnswer must be a single option ID string.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_target_opt_text := v_opt_map ->> (v_raw_correct #>> '{}');
      IF v_target_opt_text IS NULL THEN
        RAISE EXCEPTION 'True/False question % correctAnswer does not match any child option.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_target_opt_uuid := v_target_opt_text::uuid;
      v_canonical_correct := pg_catalog.to_jsonb(v_target_opt_uuid::text);

    ELSIF v_q_type = 'short_answer' THEN
      IF pg_catalog.jsonb_typeof(v_raw_correct) = 'string' THEN
        v_sa_val := pg_catalog.btrim(v_raw_correct #>> '{}');
        IF pg_catalog.char_length(v_sa_val) < 1 OR pg_catalog.char_length(v_sa_val) > 160 THEN
          RAISE EXCEPTION 'Short answer question % correctAnswer string must be between 1 and 160 characters.', v_q_idx USING ERRCODE = '22023';
        END IF;
        v_canonical_correct := pg_catalog.to_jsonb(v_sa_val);
      ELSIF pg_catalog.jsonb_typeof(v_raw_correct) = 'array' THEN
        IF pg_catalog.jsonb_array_length(v_raw_correct) < 1 OR pg_catalog.jsonb_array_length(v_raw_correct) > 20 THEN
          RAISE EXCEPTION 'Short answer question % correctAnswer array must contain 1 to 20 answers.', v_q_idx USING ERRCODE = '22023';
        END IF;
        v_sa_arr := '[]'::jsonb;
        FOR v_sa_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_raw_correct) LOOP
          IF pg_catalog.jsonb_typeof(v_sa_item) <> 'string' THEN
            RAISE EXCEPTION 'Short answer question % array entries must be strings.', v_q_idx USING ERRCODE = '22023';
          END IF;
          v_sa_val := pg_catalog.btrim(v_sa_item #>> '{}');
          IF pg_catalog.char_length(v_sa_val) < 1 OR pg_catalog.char_length(v_sa_val) > 160 THEN
            RAISE EXCEPTION 'Short answer question % accepted answer must be 1 to 160 characters.', v_q_idx USING ERRCODE = '22023';
          END IF;
          v_sa_arr := v_sa_arr || pg_catalog.jsonb_build_array(v_sa_val);
        END LOOP;
        v_canonical_correct := v_sa_arr;
      ELSE
        RAISE EXCEPTION 'Short answer question % correctAnswer must be a non-empty string or array of strings.', v_q_idx USING ERRCODE = '22023';
      END IF;

    ELSIF v_q_type = 'sequence' THEN
      IF pg_catalog.jsonb_typeof(v_raw_correct) <> 'array'
         OR pg_catalog.jsonb_array_length(v_raw_correct) < 2
         OR pg_catalog.jsonb_array_length(v_raw_correct) > 20 THEN
        RAISE EXCEPTION 'Sequence question % correctAnswer must be an array of 2 to 20 scalar steps.', v_q_idx USING ERRCODE = '22023';
      END IF;
      FOR v_seq_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_raw_correct) LOOP
        IF pg_catalog.jsonb_typeof(v_seq_item) NOT IN ('string', 'number') THEN
          RAISE EXCEPTION 'Sequence question % steps must be strings or numbers.', v_q_idx USING ERRCODE = '22023';
        END IF;
        IF pg_catalog.jsonb_typeof(v_seq_item) = 'string'
           AND pg_catalog.char_length(pg_catalog.btrim(v_seq_item #>> '{}')) = 0 THEN
          RAISE EXCEPTION 'Sequence question % string steps cannot be empty.', v_q_idx USING ERRCODE = '22023';
        END IF;
      END LOOP;
      v_canonical_correct := v_raw_correct;

    ELSIF v_q_type = 'matching' THEN
      IF v_opt_count < 2 OR v_opt_count > 12 THEN
        RAISE EXCEPTION 'Matching question % must have between 2 and 12 options.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_match_seen_left := ARRAY[]::text[];

      IF pg_catalog.jsonb_typeof(v_raw_correct) = 'object' THEN
        v_match_obj := '{}'::jsonb;
        FOR v_match_key, v_match_val IN SELECT key, value FROM pg_catalog.jsonb_each(v_raw_correct) LOOP
          v_left_raw := v_opt_map ->> v_match_key;
          IF v_left_raw IS NULL THEN
            RAISE EXCEPTION 'Matching question % references unknown option key %.', v_q_idx, v_match_key USING ERRCODE = '22023';
          END IF;
          IF pg_catalog.jsonb_typeof(v_match_val) <> 'string'
             OR pg_catalog.char_length(pg_catalog.btrim(v_match_val #>> '{}')) = 0 THEN
            RAISE EXCEPTION 'Matching question % pair value for % must be a non-empty string.', v_q_idx, v_match_key USING ERRCODE = '22023';
          END IF;
          v_right_raw := COALESCE(v_opt_map ->> (v_match_val #>> '{}'), pg_catalog.btrim(v_match_val #>> '{}'));
          v_match_obj := v_match_obj || pg_catalog.jsonb_build_object(v_left_raw, v_right_raw);
          v_match_seen_left := pg_catalog.array_append(v_match_seen_left, v_left_raw);
        END LOOP;
        IF COALESCE(pg_catalog.array_length(v_match_seen_left, 1), 0) < 2 THEN
          RAISE EXCEPTION 'Matching question % requires at least 2 pair mappings.', v_q_idx USING ERRCODE = '22023';
        END IF;
        v_canonical_correct := v_match_obj;

      ELSIF pg_catalog.jsonb_typeof(v_raw_correct) = 'array' THEN
        IF pg_catalog.jsonb_array_length(v_raw_correct) < 2 THEN
          RAISE EXCEPTION 'Matching question % requires at least 2 pair mappings.', v_q_idx USING ERRCODE = '22023';
        END IF;
        v_match_arr := '[]'::jsonb;
        FOR v_match_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_raw_correct) LOOP
          IF pg_catalog.jsonb_typeof(v_match_item) <> 'object' THEN
            RAISE EXCEPTION 'Matching question % pair entries must be objects.', v_q_idx USING ERRCODE = '22023';
          END IF;
          v_left_raw := NULLIF(pg_catalog.btrim(COALESCE(v_match_item->>'leftOptionId', v_match_item->>'optionId', '')), '');
          v_right_raw := NULLIF(pg_catalog.btrim(COALESCE(v_match_item->>'rightOptionId', v_match_item->>'rightValue', v_match_item->>'match', '')), '');
          IF v_left_raw IS NULL OR v_right_raw IS NULL THEN
            RAISE EXCEPTION 'Matching question % pair entry requires leftOptionId/optionId and rightOptionId/rightValue/match.', v_q_idx USING ERRCODE = '22023';
          END IF;
          IF (v_opt_map ->> v_left_raw) IS NULL THEN
            RAISE EXCEPTION 'Matching question % references unknown left option %.', v_q_idx, v_left_raw USING ERRCODE = '22023';
          END IF;
          v_left_uuid := (v_opt_map ->> v_left_raw)::uuid;
          IF v_left_uuid::text = ANY (v_match_seen_left) THEN
            RAISE EXCEPTION 'Matching question % contains duplicate pair source %.', v_q_idx, v_left_raw USING ERRCODE = '22023';
          END IF;
          v_match_seen_left := pg_catalog.array_append(v_match_seen_left, v_left_uuid::text);
          IF (v_opt_map ->> v_right_raw) IS NOT NULL THEN
            v_right_uuid := (v_opt_map ->> v_right_raw)::uuid;
            v_match_arr := v_match_arr || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('leftOptionId', v_left_uuid::text, 'rightOptionId', v_right_uuid::text)
            );
          ELSE
            v_match_arr := v_match_arr || pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('leftOptionId', v_left_uuid::text, 'rightValue', v_right_raw)
            );
          END IF;
        END LOOP;
        v_canonical_correct := v_match_arr;
      ELSE
        RAISE EXCEPTION 'Matching question % correctAnswer must be an object or array of pairs.', v_q_idx USING ERRCODE = '22023';
      END IF;

    ELSIF v_q_type = 'ordering' THEN
      IF v_opt_count < 2 OR v_opt_count > 10 THEN
        RAISE EXCEPTION 'Ordering question % must have between 2 and 10 options.', v_q_idx USING ERRCODE = '22023';
      END IF;
      IF pg_catalog.jsonb_typeof(v_raw_correct) <> 'array'
         OR pg_catalog.jsonb_array_length(v_raw_correct) <> v_opt_count THEN
        RAISE EXCEPTION 'Ordering question % correctAnswer must list every option ID once.', v_q_idx USING ERRCODE = '22023';
      END IF;
      v_ord_seen := ARRAY[]::uuid[];
      v_ord_arr := '[]'::jsonb;
      FOR v_ord_elem IN SELECT value FROM pg_catalog.jsonb_array_elements_text(v_raw_correct) LOOP
        v_target_opt_text := v_opt_map ->> v_ord_elem;
        IF v_target_opt_text IS NULL THEN
          RAISE EXCEPTION 'Ordering question % correctAnswer contains unknown option ID %.', v_q_idx, v_ord_elem USING ERRCODE = '22023';
        END IF;
        v_target_opt_uuid := v_target_opt_text::uuid;
        IF v_target_opt_uuid = ANY (v_ord_seen) THEN
          RAISE EXCEPTION 'Ordering question % correctAnswer contains duplicate option ID %.', v_q_idx, v_ord_elem USING ERRCODE = '22023';
        END IF;
        v_ord_seen := pg_catalog.array_append(v_ord_seen, v_target_opt_uuid);
        v_ord_arr := v_ord_arr || pg_catalog.jsonb_build_array(v_target_opt_uuid::text);
      END LOOP;
      v_canonical_correct := v_ord_arr;
      v_target_opt_uuid := NULL;
    END IF;

    -- Upsert question row (order_index normalized 0..N-1; unique check is DEFERRABLE)
    INSERT INTO public.quiz_questions (
      id,
      quiz_id,
      order_index,
      question_type,
      prompt,
      correct_answer,
      explanation,
      points,
      time_limit_seconds,
      media_url,
      metadata,
      created_at,
      updated_at
    )
    VALUES (
      v_q_id,
      p_quiz_id,
      v_q_idx,
      v_q_type,
      v_prompt,
      v_canonical_correct,
      v_explanation,
      v_points,
      v_time_limit,
      v_media_url,
      v_metadata,
      v_now,
      v_now
    )
    ON CONFLICT (id) DO UPDATE
      SET order_index = EXCLUDED.order_index,
          question_type = EXCLUDED.question_type,
          prompt = EXCLUDED.prompt,
          correct_answer = EXCLUDED.correct_answer,
          explanation = EXCLUDED.explanation,
          points = EXCLUDED.points,
          time_limit_seconds = EXCLUDED.time_limit_seconds,
          media_url = EXCLUDED.media_url,
          metadata = EXCLUDED.metadata,
          updated_at = v_now;

    -- Delete removed options for this question, then upsert options 0..M-1
    DELETE FROM public.question_options qo
     WHERE qo.question_id = v_q_id
       AND NOT (qo.id = ANY (v_opt_uuids));

    FOR v_opt_idx IN 1..v_opt_count LOOP
      v_opt_id := v_opt_uuids[v_opt_idx];
      INSERT INTO public.question_options (
        id,
        question_id,
        order_index,
        label,
        is_correct,
        option_metadata,
        created_at,
        updated_at
      )
      VALUES (
        v_opt_id,
        v_q_id,
        v_opt_idx - 1,
        v_opt_labels[v_opt_idx],
        (v_target_opt_uuid IS NOT NULL AND v_opt_id = v_target_opt_uuid),
        v_opt_metas[v_opt_idx],
        v_now,
        v_now
      )
      ON CONFLICT (id) DO UPDATE
        SET order_index = EXCLUDED.order_index,
            label = EXCLUDED.label,
            is_correct = EXCLUDED.is_correct,
            option_metadata = EXCLUDED.option_metadata,
            updated_at = v_now;
    END LOOP;
  END LOOP;

  -- Build authoritative JSONB response from persisted rows
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', qq.id,
        'quizId', qq.quiz_id,
        'orderIndex', qq.order_index,
        'type', qq.question_type,
        'prompt', qq.prompt,
        'correctAnswer', qq.correct_answer,
        'explanation', qq.explanation,
        'points', qq.points,
        'timeLimitSeconds', qq.time_limit_seconds,
        'mediaUrl', qq.media_url,
        'metadata', qq.metadata,
        'options', COALESCE((
          SELECT pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
              'id', qo.id,
              'orderIndex', qo.order_index,
              'label', qo.label,
              'isCorrect', qo.is_correct,
              'optionMetadata', qo.option_metadata
            )
            ORDER BY qo.order_index ASC
          )
          FROM public.question_options qo
          WHERE qo.question_id = qq.id
        ), '[]'::jsonb)
      )
      ORDER BY qq.order_index ASC
    ),
    '[]'::jsonb
  )
    INTO v_questions_out
    FROM public.quiz_questions qq
   WHERE qq.quiz_id = p_quiz_id;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_quiz_row.id,
    'ownerAuthId', v_quiz_row.owner_auth_id,
    'legacyLocalId', v_quiz_row.legacy_local_id,
    'title', v_quiz_row.title,
    'description', v_quiz_row.description,
    'subject', v_quiz_row.subject,
    'gradeLevel', v_quiz_row.grade_level,
    'gameMode', v_quiz_row.game_mode,
    'competitionMode', v_quiz_row.default_competition_mode,
    'status', v_quiz_row.status,
    'modeConfig', v_quiz_row.mode_config,
    'deletedAt', v_quiz_row.deleted_at,
    'createdAt', v_quiz_row.created_at,
    'updatedAt', v_quiz_row.updated_at,
    'questions', v_questions_out
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Client RPC: save_quiz
--    Relies naturally on DEFERRABLE INITIALLY DEFERRED without SET CONSTRAINTS.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.save_quiz(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_pending_at timestamptz;
  v_raw_id text;
  v_quiz_id uuid;
  v_existing public.quizzes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Quiz payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  -- 1. Lock profile FOR KEY SHARE to guard deletion_pending_at & FK consistency
  SELECT p.deletion_pending_at
    INTO v_pending_at
    FROM public.profiles p
   WHERE p.id = v_uid
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is required before saving quizzes (profile_required).' USING ERRCODE = 'P0002';
  END IF;

  IF v_pending_at IS NOT NULL THEN
    RAISE EXCEPTION 'Account deletion is pending (account_deletion_pending).' USING ERRCODE = '42501';
  END IF;

  v_raw_id := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'id', '')), '');
  IF v_raw_id IS NULL THEN
    v_quiz_id := pg_catalog.gen_random_uuid();
  ELSE
    BEGIN
      v_quiz_id := v_raw_id::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Invalid quiz id UUID: %', v_raw_id USING ERRCODE = '22023';
    END;

    -- 2. Lock target quiz row and verify ownership & non-deleted status
    SELECT *
      INTO v_existing
      FROM public.quizzes q
     WHERE q.id = v_quiz_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Quiz % not found.', v_quiz_id USING ERRCODE = 'P0002';
    END IF;

    IF v_existing.owner_auth_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Not authorized to modify quiz %.', v_quiz_id USING ERRCODE = '42501';
    END IF;

    IF v_existing.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot update soft-deleted quiz % (quiz_deleted).', v_quiz_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN public.fn_upsert_quiz_contents(v_uid, v_quiz_id, p_payload, NULL);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Client RPC: import_local_quizzes
--    Idempotent Sprint 2 localStorage draft import with per-draft subtransaction
--    isolation and schema-qualified 4-constraint evaluation.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.import_local_quizzes(p_drafts jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_pending_at timestamptz;
  v_draft_count integer;
  v_idx integer;
  v_draft jsonb;
  v_legacy_id text;
  v_existing_quiz_id uuid;
  v_new_quiz_id uuid;
  v_saved_quiz jsonb;
  v_conflict_constraint text;

  v_imported_count integer := 0;
  v_already_count integer := 0;
  v_failed_count integer := 0;
  v_mappings jsonb := '[]'::jsonb;
  v_failures jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  -- 1. Lock profile FOR KEY SHARE to guard deletion_pending_at & FK consistency
  SELECT p.deletion_pending_at
    INTO v_pending_at
    FROM public.profiles p
   WHERE p.id = v_uid
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is required before importing quizzes (profile_required).' USING ERRCODE = 'P0002';
  END IF;

  IF v_pending_at IS NOT NULL THEN
    RAISE EXCEPTION 'Account deletion is pending (account_deletion_pending).' USING ERRCODE = '42501';
  END IF;

  IF p_drafts IS NULL OR pg_catalog.jsonb_typeof(p_drafts) <> 'array' THEN
    RAISE EXCEPTION 'Drafts payload must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  v_draft_count := pg_catalog.jsonb_array_length(p_drafts);
  IF v_draft_count > 50 THEN
    RAISE EXCEPTION 'Cannot import more than 50 drafts per call.' USING ERRCODE = '22023';
  END IF;

  FOR v_idx IN 0..(v_draft_count - 1) LOOP
    v_draft := p_drafts -> v_idx;
    v_legacy_id := NULL;
    IF pg_catalog.jsonb_typeof(v_draft) = 'object' THEN
      v_legacy_id := NULLIF(pg_catalog.btrim(COALESCE(v_draft->>'id', '')), '');
    END IF;

    BEGIN
      IF pg_catalog.jsonb_typeof(v_draft) <> 'object' OR v_legacy_id IS NULL THEN
        RAISE EXCEPTION 'Draft at index % must be an object with a non-empty legacy id.', v_idx
          USING ERRCODE = '22023';
      END IF;

      -- Check existing import idempotently under owner_auth_id + legacy_local_id
      SELECT q.id
        INTO v_existing_quiz_id
        FROM public.quizzes q
       WHERE q.owner_auth_id = v_uid
         AND q.legacy_local_id = v_legacy_id;

      IF FOUND THEN
        v_already_count := v_already_count + 1;
        v_mappings := v_mappings || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'legacyLocalId', v_legacy_id,
            'quizId', v_existing_quiz_id,
            'status', 'already_imported'
          )
        );
      ELSE
        BEGIN
          v_new_quiz_id := pg_catalog.gen_random_uuid();
          v_saved_quiz := public.fn_upsert_quiz_contents(v_uid, v_new_quiz_id, v_draft, v_legacy_id);

          -- Flush ONLY the 4 schema-qualified quiz constraints inside this draft's subtransaction
          -- so any deferred failure rolls back strictly this draft without affecting others.
          SET CONSTRAINTS
            public.quiz_questions_quiz_order_uk,
            public.question_options_question_order_uk,
            public.trg_question_options_consistency,
            public.trg_quiz_questions_consistency
            IMMEDIATE;
          SET CONSTRAINTS
            public.quiz_questions_quiz_order_uk,
            public.question_options_question_order_uk,
            public.trg_question_options_consistency,
            public.trg_quiz_questions_consistency
            DEFERRED;

          v_imported_count := v_imported_count + 1;
          v_mappings := v_mappings || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'legacyLocalId', v_legacy_id,
              'quizId', (v_saved_quiz->>'id')::uuid,
              'status', 'imported'
            )
          );
        EXCEPTION WHEN unique_violation THEN
          GET STACKED DIAGNOSTICS v_conflict_constraint = CONSTRAINT_NAME;
          IF v_conflict_constraint = 'quizzes_owner_legacy_local_uidx' THEN
            -- Concurrent winner committed between initial SELECT and INSERT;
            -- subtransaction rollback already discarded our tentative insert.
            SELECT q.id
              INTO v_existing_quiz_id
              FROM public.quizzes q
             WHERE q.owner_auth_id = v_uid
               AND q.legacy_local_id = v_legacy_id;

            IF FOUND THEN
              v_already_count := v_already_count + 1;
              v_mappings := v_mappings || pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object(
                  'legacyLocalId', v_legacy_id,
                  'quizId', v_existing_quiz_id,
                  'status', 'already_imported'
                )
              );
            ELSE
              RAISE;
            END IF;
          ELSE
            RAISE;
          END IF;
        END;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Subtransaction rollback automatically discards this draft's inserts
      -- and restores constraint modes to DEFERRED.
      v_failed_count := v_failed_count + 1;
      v_failures := v_failures || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'index', v_idx,
          'legacyLocalId', v_legacy_id,
          'sqlstate', SQLSTATE,
          'reason', SQLERRM
        )
      );
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'importedCount', v_imported_count,
    'alreadyImportedCount', v_already_count,
    'failedCount', v_failed_count,
    'mappings', v_mappings,
    'failures', v_failures
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Client RPC: soft_delete_quiz
--    Archives & soft-deletes owned quiz while preserving rooms/sessions FKs.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.soft_delete_quiz(p_quiz_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_pending_at timestamptz;
  v_quiz public.quizzes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_quiz_id IS NULL THEN
    RAISE EXCEPTION 'p_quiz_id is required.' USING ERRCODE = '22023';
  END IF;

  -- 1. Lock profile FOR KEY SHARE to guard deletion_pending_at & FK consistency
  SELECT p.deletion_pending_at
    INTO v_pending_at
    FROM public.profiles p
   WHERE p.id = v_uid
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is required (profile_required).' USING ERRCODE = 'P0002';
  END IF;

  IF v_pending_at IS NOT NULL THEN
    RAISE EXCEPTION 'Account deletion is pending (account_deletion_pending).' USING ERRCODE = '42501';
  END IF;

  -- 2. Lock quiz row FOR UPDATE and verify ownership
  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = p_quiz_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quiz % not found.', p_quiz_id USING ERRCODE = 'P0002';
  END IF;

  IF v_quiz.owner_auth_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Not authorized to delete quiz %.', p_quiz_id USING ERRCODE = '42501';
  END IF;

  IF v_quiz.deleted_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'quizId', v_quiz.id,
      'status', v_quiz.status,
      'deletedAt', v_quiz.deleted_at,
      'alreadyDeleted', true
    );
  END IF;

  UPDATE public.quizzes
     SET deleted_at = v_now,
         status = 'archived',
         updated_at = v_now
   WHERE id = p_quiz_id
   RETURNING * INTO v_quiz;

  RETURN pg_catalog.jsonb_build_object(
    'quizId', v_quiz.id,
    'status', v_quiz.status,
    'deletedAt', v_quiz.deleted_at,
    'alreadyDeleted', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- Least-privilege EXECUTE grants for all 8 functions
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.fn_anonymize_profile_data(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_prepare_profile_deletion() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_upsert_quiz_contents(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.upsert_my_profile(text, text, public.user_role_hint, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.anonymize_and_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_quiz(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.import_local_quizzes(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.soft_delete_quiz(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Client-facing RPCs: authenticated ONLY (no service_role access needed)
GRANT EXECUTE ON FUNCTION public.upsert_my_profile(text, text, public.user_role_hint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_quiz(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.import_local_quizzes(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.soft_delete_quiz(uuid) TO authenticated;

-- Account deletion prep RPC: service_role ONLY
GRANT EXECUTE ON FUNCTION public.anonymize_and_prepare_account_deletion(uuid) TO service_role;
