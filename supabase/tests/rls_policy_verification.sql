-- ============================================================================
-- Sprint 3B.2C-2 — RLS Policy, Privilege & Negative Security Verification
-- Usage: Run inside a disposable local or staging PostgreSQL 17+ database
--        after applying Migrations 01-10. Wrapped in BEGIN ... ROLLBACK so
--        zero test fixtures persist.
--
-- Testing Boundary Notice:
--   Role switching (`SET LOCAL ROLE authenticated` / `anon`) combined with
--   `request.jwt.claim.sub` / `request.jwt.claims` simulates PostgreSQL RLS
--   (`auth.uid()`) and column/table grants directly in SQL, NOT HTTP GoTrue JWT
--   signature validation or PostgREST routing (`db_schemas` exposure checks).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Metadata Audit: 15 RLS tables, 22 public policies, 0 realtime policies,
--    column-level privileges, zero-grant tables, and private schema helpers
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_expected_tables text[] := ARRAY[
    'profiles',
    'quizzes',
    'quiz_questions',
    'question_options',
    'rooms',
    'room_players',
    'teams',
    'team_members',
    'game_sessions',
    'session_questions',
    'session_question_keys',
    'player_answers',
    'player_scores',
    'score_events',
    'room_creation_idempotency'
  ];
  v_helpers text[] := ARRAY[
    'private.rls_is_room_host(uuid)',
    'private.rls_is_eligible_room_participant(uuid)',
    'private.rls_can_participant_read_room(uuid)',
    'private.rls_can_participant_read_session_results(uuid,uuid)',
    'private.rls_can_participant_read_round_results(uuid,uuid)',
    'private.rls_is_own_eligible_room_player(uuid,uuid)',
    'private.rls_is_session_host(uuid)',
    'private.rls_can_player_read_session_question(uuid,integer,timestamptz)',
    'private.rls_can_host_read_round_submissions(uuid,uuid)'
  ];
  v_tbl text;
  v_sig text;
  v_rls boolean;
  v_secdef boolean;
  v_proconfig text[];
  v_policy_count integer;
  v_realtime_policy_count integer;
  v_col text;
BEGIN
  FOREACH v_tbl IN ARRAY v_expected_tables LOOP
    SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_tbl
       AND c.relkind = 'r';

    IF v_rls IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Expected RLS enabled on public.%', v_tbl;
    END IF;

    IF has_table_privilege('anon', format('public.%I', v_tbl), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'anon must hold zero privileges on public.%', v_tbl;
    END IF;

    IF NOT has_table_privilege('service_role', format('public.%I', v_tbl), 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'service_role missing expected DML privileges on public.%', v_tbl;
    END IF;
  END LOOP;

  -- Zero authenticated privileges on private server-only tables
  IF has_table_privilege('authenticated', 'public.session_question_keys', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'authenticated must hold zero privileges on public.session_question_keys';
  END IF;

  IF has_table_privilege('authenticated', 'public.room_creation_idempotency', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'authenticated must hold zero privileges on public.room_creation_idempotency';
  END IF;

  -- Zero direct DML for authenticated across all 15 tables (including profiles UPDATE revoked)
  FOREACH v_tbl IN ARRAY v_expected_tables LOOP
    IF has_table_privilege('authenticated', format('public.%I', v_tbl), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'authenticated must not hold direct INSERT/UPDATE/DELETE/DDL privilege on public.%', v_tbl;
    END IF;
  END LOOP;

  -- Column-level SELECT on public.profiles
  FOREACH v_col IN ARRAY ARRAY['id', 'is_anonymous', 'last_role_hint', 'display_name', 'avatar_emoji', 'created_at', 'updated_at'] LOOP
    IF NOT has_column_privilege('authenticated', 'public.profiles', v_col, 'SELECT') THEN
      RAISE EXCEPTION 'authenticated missing SELECT on safe profile column %', v_col;
    END IF;
  END LOOP;

  FOREACH v_col IN ARRAY ARRAY['legacy_guest_teacher_id', 'deletion_pending_at'] LOOP
    IF has_column_privilege('authenticated', 'public.profiles', v_col, 'SELECT')
       OR has_column_privilege('authenticated', 'public.profiles', v_col, 'UPDATE') THEN
      RAISE EXCEPTION 'authenticated must not hold SELECT or UPDATE on protected profile column %', v_col;
    END IF;
  END LOOP;

  IF has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'avatar_emoji', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'last_role_hint', 'UPDATE') THEN
    RAISE EXCEPTION 'Direct UPDATE on public.profiles must be revoked (RPC-only via upsert_my_profile)';
  END IF;

  -- Column-level SELECT on public.room_players
  FOREACH v_col IN ARRAY ARRAY['id', 'room_id', 'nickname', 'avatar_emoji', 'is_connected', 'connection_status', 'last_seen_at', 'joined_at', 'left_at'] LOOP
    IF NOT has_column_privilege('authenticated', 'public.room_players', v_col, 'SELECT') THEN
      RAISE EXCEPTION 'authenticated missing SELECT on safe room_players column %', v_col;
    END IF;
  END LOOP;

  IF has_column_privilege('authenticated', 'public.room_players', 'auth_user_id', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must not hold SELECT on public.room_players.auth_user_id';
  END IF;

  -- Exact policy counts (22 in public; 0 on private tables; 0 added to realtime.messages)
  SELECT pg_catalog.count(*)::integer
    INTO v_policy_count
    FROM pg_catalog.pg_policies
   WHERE schemaname = 'public';

  IF v_policy_count <> 22 THEN
    RAISE EXCEPTION 'Expected exactly 22 public RLS policies in Migration 10, found %', v_policy_count;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('session_question_keys', 'room_creation_idempotency')
  ) THEN
    RAISE EXCEPTION 'Zero policies permitted on session_question_keys or room_creation_idempotency';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
  ) THEN
    RAISE EXCEPTION 'Unexpected client mutation policy found in public schema';
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_realtime_policy_count
    FROM pg_catalog.pg_policies
   WHERE schemaname = 'realtime'
     AND tablename = 'messages';

  -- Migration 10 does not manage realtime.messages; verify no custom Migration 10 rls_-prefixed policies exist
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'realtime'
       AND tablename = 'messages'
       AND policyname LIKE 'rls\_%' ESCAPE '\'
  ) THEN
    RAISE EXCEPTION 'Migration 10 must not create realtime.messages policies (found rls_*-prefixed policy; realtime.messages policy count=%)', v_realtime_policy_count;
  END IF;

  -- Verify schema private privileges & all 9 private.rls_* helpers
  IF has_schema_privilege('anon', 'private', 'USAGE')
     OR has_schema_privilege('anon', 'private', 'CREATE') THEN
    RAISE EXCEPTION 'anon must not hold privileges on schema private';
  END IF;

  IF NOT has_schema_privilege('authenticated', 'private', 'USAGE')
     OR has_schema_privilege('authenticated', 'private', 'CREATE') THEN
    RAISE EXCEPTION 'authenticated must hold USAGE only on schema private';
  END IF;

  FOREACH v_sig IN ARRAY v_helpers LOOP
    SELECT p.prosecdef, p.proconfig
      INTO v_secdef, v_proconfig
      FROM pg_catalog.pg_proc p
     WHERE p.oid = v_sig::regprocedure;

    IF v_secdef IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Helper % must be SECURITY DEFINER', v_sig;
    END IF;

    IF v_proconfig IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.unnest(v_proconfig) AS cfg
       WHERE cfg IN ('search_path=', 'search_path=""')
    ) THEN
      RAISE EXCEPTION 'Helper % must enforce empty search_path (proconfig=%)', v_sig, v_proconfig;
    END IF;

    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Helper % must not grant EXECUTE to anon or service_role', v_sig;
    END IF;

    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Helper % missing EXECUTE for authenticated', v_sig;
    END IF;
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Functional & Negative Security Verification (All 22 Policies, Cross-Room
--    Isolation, Phase Gates incl. leaderboard, Question Progression, Closed Room
--    Results, Soft-Deleted Quizzes + Options, RPC-Only Boundary, No 42P17)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_host_a uuid := gen_random_uuid();
  v_teacher_b uuid := gen_random_uuid();
  v_player_1 uuid := gen_random_uuid();
  v_player_2 uuid := gen_random_uuid();
  v_player_left uuid := gen_random_uuid();
  v_player_b uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();

  v_quiz_a_id uuid;
  v_quiz_a_q_id uuid;
  v_quiz_deleted_id uuid;
  v_deleted_q_id uuid;
  v_quiz_b_id uuid;

  v_room_json jsonb;
  v_room_id uuid;
  v_room_code text;
  v_team_purple_id uuid;

  v_room_b_json jsonb;
  v_room_b_id uuid;
  v_room_b_code text;
  v_team_b_id uuid;
  v_pb_join jsonb;
  v_pb_rp_id uuid;
  v_sess_b_id uuid := gen_random_uuid();
  v_sq_b0_id uuid := gen_random_uuid();
  v_pa_b1_id uuid := gen_random_uuid();
  v_se_b1_id uuid := gen_random_uuid();

  v_room_closed_unfin_id uuid := gen_random_uuid();
  v_sess_closed_unfin_id uuid := gen_random_uuid();
  v_closed_unfin_rp_id uuid := gen_random_uuid();
  v_closed_unfin_sq_id uuid := gen_random_uuid();
  v_closed_unfin_pa_id uuid := gen_random_uuid();

  v_p1_join jsonb;
  v_p2_join jsonb;
  v_p3_join jsonb;
  v_p1_rp_id uuid;
  v_p2_rp_id uuid;
  v_p3_rp_id uuid;

  v_session_id uuid := gen_random_uuid();
  v_sq0_id uuid := gen_random_uuid();
  v_sq1_id uuid := gen_random_uuid();
  v_sq2_id uuid := gen_random_uuid();
  v_pa1_id uuid := gen_random_uuid();
  v_pa2_id uuid := gen_random_uuid();
  v_se1_id uuid := gen_random_uuid();
  v_se2_id uuid := gen_random_uuid();

  v_cnt integer;
  v_own_cnt integer;
  v_seen_order integer;
  v_dummy_bool boolean;
  v_dummy_uuid uuid;
  v_profile_ret jsonb;
BEGIN
  -- Seed isolated auth.users rows
  INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
  VALUES
    (v_host_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_teacher_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_left, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_outsider, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true);

  -- Onboard Host A + active quiz + soft-deleted MC quiz (with question_options) via RPCs
  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_profile_ret := public.upsert_my_profile('Host A', '🦊', 'guest_teacher', 'gt_host_a_rls_01');
  IF (v_profile_ret->>'legacyGuestTeacherId') <> 'gt_host_a_rls_01' THEN
    RAISE EXCEPTION 'upsert_my_profile failed to persist legacyGuestTeacherId';
  END IF;

  v_quiz_a_id := (public.save_quiz($q1${
    "title": "RLS Quiz A",
    "subject": "Science",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "team_battle",
    "status": "ready",
    "questions": [
      {
        "type": "multiple_choice",
        "prompt": "Water formula?",
        "correctAnswer": "opt_h2o",
        "explanation": "Two H one O",
        "options": [
          { "id": "opt_h2o", "label": "H2O" },
          { "id": "opt_co2", "label": "CO2" }
        ]
      }
    ]
  }$q1$::jsonb)->>'id')::uuid;

  v_quiz_deleted_id := (public.save_quiz($qdel${
    "title": "RLS Soft Deleted Quiz",
    "subject": "Math",
    "gradeLevel": "elementary",
    "gameMode": "quick-quiz",
    "questions": [
      {
        "type": "multiple_choice",
        "prompt": "3+3?",
        "correctAnswer": "opt_six",
        "explanation": "Sum of 3 and 3",
        "options": [
          { "id": "opt_six", "label": "6" },
          { "id": "opt_seven", "label": "7" }
        ]
      }
    ]
  }$qdel$::jsonb)->>'id')::uuid;
  PERFORM public.soft_delete_quiz(v_quiz_deleted_id);
  RESET ROLE;

  SELECT id INTO v_quiz_a_q_id FROM public.quiz_questions WHERE quiz_id = v_quiz_a_id;
  SELECT id INTO v_deleted_q_id FROM public.quiz_questions WHERE quiz_id = v_quiz_deleted_id;

  FOR v_dummy_uuid IN SELECT unnest(ARRAY[v_teacher_b, v_player_1, v_player_2, v_player_left, v_player_b, v_outsider]) LOOP
    PERFORM set_config('request.jwt.claim.sub', v_dummy_uuid::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dummy_uuid::text, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.upsert_my_profile(
      'User ' || left(v_dummy_uuid::text, 4),
      '🚀',
      CASE WHEN v_dummy_uuid IN (v_teacher_b, v_outsider) THEN 'guest_teacher'::public.user_role_hint ELSE 'guest_player'::public.user_role_hint END,
      NULL
    );
    RESET ROLE;
  END LOOP;

  -- Create Quiz B owned by Teacher B for cross-room / cross-host isolation checks
  PERFORM set_config('request.jwt.claim.sub', v_teacher_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_quiz_b_id := (public.save_quiz($qb${
    "title": "RLS Quiz B",
    "subject": "History",
    "gradeLevel": "senior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "team_battle",
    "status": "ready",
    "questions": [
      {
        "type": "short_answer",
        "prompt": "Capital of France?",
        "correctAnswer": "Paris"
      }
    ]
  }$qb$::jsonb)->>'id')::uuid;
  RESET ROLE;

  -- Create Room A + Room B and admit players via service_role RPCs
  SET LOCAL ROLE service_role;
  v_room_json := public.create_room(v_host_a, v_quiz_a_id, 'rls_test_room_idem_0001', 'team_battle', '{}'::jsonb, 10, 2);
  v_room_id := (v_room_json->>'roomId')::uuid;
  v_room_code := v_room_json->>'roomCode';
  v_team_purple_id := (v_room_json->'teams'->0->>'id')::uuid;

  v_p1_join := public.join_room_by_code(v_player_1, v_room_code, 'PlayerOne', '🦊');
  v_p1_rp_id := (v_p1_join->>'roomPlayerId')::uuid;

  v_p2_join := public.join_room_by_code(v_player_2, v_room_code, 'PlayerTwo', '🦉');
  v_p2_rp_id := (v_p2_join->>'roomPlayerId')::uuid;

  v_p3_join := public.join_room_by_code(v_player_left, v_room_code, 'PlayerLeft', '🐯');
  v_p3_rp_id := (v_p3_join->>'roomPlayerId')::uuid;

  v_room_b_json := public.create_room(v_teacher_b, v_quiz_b_id, 'rls_test_room_b_idem_0001', 'team_battle', '{}'::jsonb, 10, 2);
  v_room_b_id := (v_room_b_json->>'roomId')::uuid;
  v_room_b_code := v_room_b_json->>'roomCode';
  v_team_b_id := (v_room_b_json->'teams'->0->>'id')::uuid;

  v_pb_join := public.join_room_by_code(v_player_b, v_room_b_code, 'PlayerBee', '🐼');
  v_pb_rp_id := (v_pb_join->>'roomPlayerId')::uuid;

  -- Test private helper cannot be invoked by service_role
  BEGIN
    EXECUTE 'SELECT private.rls_is_room_host($1)' USING v_room_id;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: service_role must not execute private helpers' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;
  RESET ROLE;

  -- Assign Player 1 (Room A) and Player B (Room B) to teams; Player 3 leaves Room A
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.assign_team(v_room_id, v_team_purple_id, NULL);
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_player_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.assign_team(v_room_b_id, v_team_b_id, NULL);
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_player_left::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_left::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.leave_room(v_room_id);
  RESET ROLE;

  -- Seed Room A session initially in 'idle' with Q0 started_at pre-set, Q1 started_at NULL,
  -- Q2 started_at non-null (testing order_index > current_question_index guard independently)
  UPDATE public.rooms SET status = 'in_progress' WHERE id = v_room_id;

  INSERT INTO public.game_sessions (
    id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase,
    current_question_index, total_questions, config_snapshot, started_at
  )
  VALUES (
    v_session_id, v_room_id, v_quiz_a_id, v_host_a, 'quick-quiz', 'team_battle', 'idle',
    0, 3, '{"quizTitle":"RLS Quiz A"}'::jsonb, pg_catalog.clock_timestamp()
  );

  INSERT INTO public.session_questions (
    id, session_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at
  )
  VALUES
    (v_sq0_id, v_session_id, 0, 'multiple_choice', 'Q0 Visible When Active?', '[{"id":"a","label":"H2O"}]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '20 seconds'),
    (v_sq1_id, v_session_id, 1, 'multiple_choice', 'Q1 Unstarted (NULL started_at)', '[{"id":"b","label":"4"}]'::jsonb, 1000, 20, NULL, NULL),
    (v_sq2_id, v_session_id, 2, 'multiple_choice', 'Q2 Ahead Of Cursor', '[{"id":"c","label":"9"}]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), NULL);

  INSERT INTO public.session_question_keys (session_question_id, correct_answer, explanation)
  VALUES
    (v_sq0_id, '"a"'::jsonb, 'Secret Q0'),
    (v_sq1_id, '"b"'::jsonb, 'Secret Q1'),
    (v_sq2_id, '"c"'::jsonb, 'Secret Q2');

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES
    (v_pa1_id, v_session_id, v_room_id, v_sq0_id, v_p1_rp_id, '"a"'::jsonb, true, 1200, pg_catalog.clock_timestamp()),
    (v_pa2_id, v_session_id, v_room_id, v_sq0_id, v_p2_rp_id, '"x"'::jsonb, false, 1800, pg_catalog.clock_timestamp());

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES
    (v_session_id, v_room_id, v_p1_rp_id, 1450, 1, 1, 1, 1, 1200),
    (v_session_id, v_room_id, v_p2_rp_id, 0, 0, 0, 0, 1, 1800);

  INSERT INTO public.score_events (id, session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES
    (v_se1_id, v_session_id, v_room_id, v_pa1_id, v_p1_rp_id, v_team_purple_id, v_sq0_id, true, 1000, 450, 0, 1450, 1200),
    (v_se2_id, v_session_id, v_room_id, v_pa2_id, v_p2_rp_id, NULL, v_sq0_id, false, 0, 0, 0, 0, 1800);

  -- Seed Room B active review data (verifies Teacher B can see Room B, while Room A Host & Player 1 see 0)
  UPDATE public.rooms SET status = 'between_questions' WHERE id = v_room_b_id;

  INSERT INTO public.game_sessions (
    id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase,
    current_question_index, total_questions, config_snapshot, started_at
  )
  VALUES (
    v_sess_b_id, v_room_b_id, v_quiz_b_id, v_teacher_b, 'quick-quiz', 'team_battle', 'question_review',
    0, 1, '{"quizTitle":"RLS Quiz B"}'::jsonb, pg_catalog.clock_timestamp()
  );

  INSERT INTO public.session_questions (
    id, session_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at
  )
  VALUES (
    v_sq_b0_id, v_sess_b_id, 0, 'short_answer', 'Capital of France?', '[]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '20 seconds'
  );

  INSERT INTO public.session_question_keys (session_question_id, correct_answer, explanation)
  VALUES (v_sq_b0_id, '"Paris"'::jsonb, 'City of Light');

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES (v_pa_b1_id, v_sess_b_id, v_room_b_id, v_sq_b0_id, v_pb_rp_id, '"Paris"'::jsonb, true, 900, pg_catalog.clock_timestamp());

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES (v_sess_b_id, v_room_b_id, v_pb_rp_id, 1300, 1, 1, 1, 1, 900);

  INSERT INTO public.score_events (id, session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES (v_se_b1_id, v_sess_b_id, v_room_b_id, v_pa_b1_id, v_pb_rp_id, v_team_b_id, v_sq_b0_id, true, 1000, 300, 0, 1300, 900);

  -- Check anon denied on tables and private helpers
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM 1 FROM public.rooms;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: anon must fail SELECT on rooms' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    SELECT private.rls_is_room_host(v_room_id) INTO v_dummy_bool;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: anon must fail calling private helper' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;
  RESET ROLE;

  -- Check session_questions hidden from participant during 'idle' & 'lobby', visible to Host A
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 0 THEN
    RAISE EXCEPTION 'Participant must see 0 session_questions in phase idle';
  END IF;
  RESET ROLE;

  UPDATE public.game_sessions SET phase = 'lobby' WHERE id = v_session_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 0 THEN
    RAISE EXCEPTION 'Participant must see 0 session_questions in phase lobby';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 3 THEN
    RAISE EXCEPTION 'Host must see all 3 session_questions even in lobby phase';
  END IF;
  RESET ROLE;

  -- Advance Room A session to question_active (index=0)
  UPDATE public.game_sessions SET phase = 'question_active' WHERE id = v_session_id;

  -- Player 1 positive & negative checks during question_active + Room B cross-room isolation
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  -- SELECT * and protected columns on profiles must fail 42501
  BEGIN
    EXECUTE 'SELECT * FROM public.profiles';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT * on profiles must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    EXECUTE 'SELECT deletion_pending_at FROM public.profiles';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT deletion_pending_at must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    EXECUTE 'SELECT legacy_guest_teacher_id FROM public.profiles';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT legacy_guest_teacher_id must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- Direct UPDATE on profiles must fail 42501
  BEGIN
    UPDATE public.profiles SET display_name = 'Bypass';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: direct UPDATE on profiles must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- Safe profile select sees only own row AND exact id = v_player_1
  SELECT pg_catalog.count(*)::integer,
         pg_catalog.count(*) FILTER (WHERE p.id = v_player_1)::integer
    INTO v_cnt, v_own_cnt
    FROM (SELECT id, is_anonymous, last_role_hint, display_name, avatar_emoji, created_at, updated_at FROM public.profiles) p;
  IF v_cnt <> 1 OR v_own_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected Player 1 to see only own profile row (cnt=%, own_cnt=%)', v_cnt, v_own_cnt;
  END IF;

  -- SELECT * and auth_user_id on room_players must fail 42501
  BEGIN
    EXECUTE 'SELECT * FROM public.room_players';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT * on room_players must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    EXECUTE 'SELECT auth_user_id FROM public.room_players';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT auth_user_id must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- Safe explicit column query + join across rooms/room_players works with NO 42P17 recursion
  SELECT pg_catalog.count(*)::integer INTO v_cnt
    FROM public.rooms r
    JOIN (
      SELECT id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at
        FROM public.room_players
    ) rp ON rp.room_id = r.id
   WHERE r.id = v_room_id;
  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'Expected non-recursive join across rooms & safe room_players columns, got % rows', v_cnt;
  END IF;

  -- Positive participant SELECT on teams_select_participant, team_members_select_participant, game_sessions_select_participant
  IF (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_session_id) <> 1 THEN
    RAISE EXCEPTION 'Eligible Player 1 must read Room A teams (2), team_members (1), and game_session (1)';
  END IF;

  -- Player 1 cross-room isolation: ZERO rows from Room B across all 9 room/game tables
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM (SELECT id, room_id FROM public.room_players WHERE room_id = v_room_b_id) rpb) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_sess_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_sess_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_id = v_room_b_id) <> 0 THEN
    RAISE EXCEPTION 'Room A Player 1 leaked rows from Teacher B Room B';
  END IF;

  -- Player 1 must fail 42501 on session_question_keys and room_creation_idempotency
  BEGIN
    EXECUTE 'SELECT * FROM public.session_question_keys';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT on session_question_keys must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  BEGIN
    EXECUTE 'SELECT * FROM public.room_creation_idempotency';
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: SELECT on room_creation_idempotency must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- Direct INSERT into player_answers must fail 42501
  BEGIN
    INSERT INTO public.player_answers (session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
    VALUES (v_session_id, v_room_id, v_sq1_id, v_p1_rp_id, '"b"'::jsonb, true, 1, pg_catalog.clock_timestamp());
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: direct INSERT on player_answers must fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- Player sees 0 rows in quizzes, quiz_questions, question_options; only Q0 in session_questions
  IF (SELECT pg_catalog.count(*) FROM public.quizzes) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.quiz_questions) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.question_options) <> 0 THEN
    RAISE EXCEPTION 'Player must see 0 rows in quizzes/quiz_questions/question_options';
  END IF;

  SELECT pg_catalog.count(*)::integer, pg_catalog.max(order_index)
    INTO v_cnt, v_seen_order
    FROM public.session_questions
   WHERE session_id = v_session_id;
  IF v_cnt <> 1 OR v_seen_order <> 0 THEN
    RAISE EXCEPTION 'Player must see only started Q0 during index=0, saw cnt=%, max_order=%', v_cnt, v_seen_order;
  END IF;

  -- Player sees ZERO rows in player_answers, score_events, AND player_scores during question_active
  IF (SELECT pg_catalog.count(*) FROM public.player_answers) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores) <> 0 THEN
    RAISE EXCEPTION 'Player must see 0 rows in player_answers/score_events/player_scores during question_active';
  END IF;
  RESET ROLE;

  -- Host A checks: zero round results during question_active, positive owner/host SELECT,
  -- soft-deleted quiz + its options hidden, AND zero cross-room rows from Room B
  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE session_id = v_session_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE session_id = v_session_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 0 THEN
    RAISE EXCEPTION 'Host must see 0 rows in player_answers/score_events/player_scores during question_active';
  END IF;

  -- Positive SELECT checks for Host A across all owned/hosted tables
  IF (SELECT pg_catalog.count(*) FROM public.quizzes WHERE id = v_quiz_a_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.quiz_questions WHERE quiz_id = v_quiz_a_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.question_options WHERE question_id = v_quiz_a_q_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM (SELECT id, room_id, nickname, avatar_emoji, is_connected, connection_status, last_seen_at, joined_at, left_at FROM public.room_players WHERE room_id = v_room_id) rph) <> 3
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_session_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 3 THEN
    RAISE EXCEPTION 'Host A missing expected positive SELECT access on owned quiz or hosted Room A tables';
  END IF;

  -- Soft-deleted quiz AND its quiz_questions & question_options must be hidden from owner
  IF (SELECT pg_catalog.count(*) FROM public.quizzes WHERE id = v_quiz_deleted_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.quiz_questions WHERE quiz_id = v_quiz_deleted_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.question_options WHERE question_id = v_deleted_q_id) <> 0 THEN
    RAISE EXCEPTION 'Soft-deleted quiz, its questions, and its options must be hidden from owner queries';
  END IF;

  -- Host A cross-room isolation: ZERO rows from Teacher B Room B across all 9 room/game tables
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM (SELECT id, room_id FROM public.room_players WHERE room_id = v_room_b_id) rphb) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_sess_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_sess_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE room_id = v_room_b_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_id = v_room_b_id) <> 0 THEN
    RAISE EXCEPTION 'Host A leaked rows from Teacher B Room B';
  END IF;
  RESET ROLE;

  -- Teacher B cannot access Host A quizzes/questions/options, CAN see own Room B & review results
  PERFORM set_config('request.jwt.claim.sub', v_teacher_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.quizzes WHERE id = v_quiz_a_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.quiz_questions WHERE quiz_id = v_quiz_a_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.question_options WHERE question_id = v_quiz_a_q_id) <> 0 THEN
    RAISE EXCEPTION 'Teacher B must not access Teacher A quizzes/questions/options';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_b_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_b_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_b_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_id = v_room_b_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE room_id = v_room_b_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_id = v_room_b_id) <> 1 THEN
    RAISE EXCEPTION 'Teacher B failed positive SELECT on own Room B in question_review';
  END IF;
  RESET ROLE;

  -- Left player & outsider see 0 rows across rooms, room_players, teams, team_members, game_sessions, session_questions, scores
  PERFORM set_config('request.jwt.claim.sub', v_player_left::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_left::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.rooms) <> 0
     OR (SELECT pg_catalog.count(*) FROM (SELECT id FROM public.room_players) rpl) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.teams) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.team_members) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.session_questions) <> 0 THEN
    RAISE EXCEPTION 'Left player must see 0 room/player/team/session rows';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_outsider::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_outsider::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE room_code = v_room_code) <> 0
     OR (SELECT pg_catalog.count(*) FROM (SELECT id FROM public.room_players WHERE room_id = v_room_id) rpo) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_session_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 0 THEN
    RAISE EXCEPTION 'Outsider with room_code/session_id must see 0 rows';
  END IF;
  RESET ROLE;

  -- Transition Room A to question_review -> Host + Player 1 see allowed results
  UPDATE public.rooms SET status = 'between_questions' WHERE id = v_room_id;
  UPDATE public.game_sessions SET phase = 'question_review' WHERE id = v_session_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_player_id <> v_p1_rp_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_player_id = v_p1_rp_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_player_id <> v_p1_rp_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_player_id = v_p1_rp_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 2 THEN
    RAISE EXCEPTION 'Unexpected Player 1 result visibility in question_review';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE session_id = v_session_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE session_id = v_session_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 2 THEN
    RAISE EXCEPTION 'Host must see all room answers/events/scores in question_review';
  END IF;
  RESET ROLE;

  -- Transition Room A to leaderboard -> Host + Player 1 retain allowed round results
  UPDATE public.game_sessions SET phase = 'leaderboard' WHERE id = v_session_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_player_id <> v_p1_rp_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_player_id = v_p1_rp_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_player_id <> v_p1_rp_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_player_id = v_p1_rp_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 2 THEN
    RAISE EXCEPTION 'Unexpected Player 1 result visibility in leaderboard phase';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE session_id = v_session_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE session_id = v_session_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 2 THEN
    RAISE EXCEPTION 'Host must see all room answers/events/scores in leaderboard phase';
  END IF;
  RESET ROLE;

  -- Transition back to question_active (Q1, started_at IS NULL initially):
  --   1. Both player and host re-locked to 0 round result rows (Opsi A)
  --   2. Q1 (started_at IS NULL) remains hidden from Player 1 even though index=1
  --   3. Once Q1 started_at is set, Player 1 sees Q0+Q1 (2 rows), while Q2 (order_index=2 > cursor=1) stays hidden
  UPDATE public.rooms SET status = 'in_progress' WHERE id = v_room_id;
  UPDATE public.game_sessions SET phase = 'question_active', current_question_index = 1 WHERE id = v_session_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores) <> 0 THEN
    RAISE EXCEPTION 'Opsi A: Player must be locked out again on Q1 question_active';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 1 THEN
    RAISE EXCEPTION 'Player must not see unstarted Q1 while started_at IS NULL even when index=1';
  END IF;
  RESET ROLE;

  UPDATE public.session_questions
     SET started_at = pg_catalog.clock_timestamp()
   WHERE id = v_sq1_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT pg_catalog.count(*)::integer, pg_catalog.max(order_index)
    INTO v_cnt, v_seen_order
    FROM public.session_questions
   WHERE session_id = v_session_id;
  IF v_cnt <> 2 OR v_seen_order <> 1 THEN
    RAISE EXCEPTION 'Player must see started Q0+Q1 and never future Q2 (index=2 > cursor=1); saw cnt=%, max=%', v_cnt, v_seen_order;
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores) <> 0 THEN
    RAISE EXCEPTION 'Opsi A: Host must be locked out again on Q1 question_active';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_session_id) <> 3 THEN
    RAISE EXCEPTION 'Host must still see all 3 session_questions during Q1';
  END IF;
  RESET ROLE;

  -- Kick Player 2 -> immediately denied across all room/team/session/score tables even when finished & closed
  SET LOCAL ROLE service_role;
  PERFORM public.kick_room_player(v_host_a, v_room_id, v_p2_rp_id);
  RESET ROLE;

  -- Closed room WITH finished session keeps access for Player 1 (even if quiz deleted!), denies P2 (kicked) & Outsider
  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.soft_delete_quiz(v_quiz_a_id);
  RESET ROLE;

  UPDATE public.game_sessions SET phase = 'finished', ended_at = pg_catalog.clock_timestamp() WHERE id = v_session_id;
  UPDATE public.rooms SET status = 'closed', closed_at = pg_catalog.clock_timestamp() WHERE id = v_room_id;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.teams WHERE room_id = v_room_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.team_members WHERE room_id = v_room_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_session_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_session_id) <> 2
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE room_player_id = v_p1_rp_id) <> 1
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE room_player_id = v_p1_rp_id) <> 1 THEN
    RAISE EXCEPTION 'Eligible Player 1 must keep reading finished session results and teams even when room is closed and quiz soft-deleted';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_player_2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_2::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.rooms) <> 0
     OR (SELECT pg_catalog.count(*) FROM (SELECT id FROM public.room_players) rpk) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.teams) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.team_members) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.session_questions) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events) <> 0 THEN
    RAISE EXCEPTION 'Kicked Player 2 must see 0 rows across all tables even on closed finished room';
  END IF;
  RESET ROLE;

  -- Closed room WITHOUT finished session (with real seeded answer/score rows) must deny participant & host results
  INSERT INTO public.rooms (id, room_code, quiz_id, host_auth_id, game_mode, competition_mode, status, settings)
  VALUES (v_room_closed_unfin_id, 'CLSUN2', v_quiz_a_id, v_host_a, 'quick-quiz', 'individual', 'closed', '{}'::jsonb);

  INSERT INTO public.room_players (id, room_id, auth_user_id, nickname)
  VALUES (v_closed_unfin_rp_id, v_room_closed_unfin_id, v_player_1, 'UnfinP1');

  INSERT INTO public.game_sessions (
    id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, current_question_index, total_questions, config_snapshot
  )
  VALUES (
    v_sess_closed_unfin_id, v_room_closed_unfin_id, v_quiz_a_id, v_host_a, 'quick-quiz', 'individual', 'question_review', 0, 1, '{}'::jsonb
  );

  INSERT INTO public.session_questions (
    id, session_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at
  )
  VALUES (
    v_closed_unfin_sq_id, v_sess_closed_unfin_id, 0, 'short_answer', 'Closed Unfinished Q0?', '[]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '20 seconds'
  );

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES (v_closed_unfin_pa_id, v_sess_closed_unfin_id, v_room_closed_unfin_id, v_closed_unfin_sq_id, v_closed_unfin_rp_id, '"x"'::jsonb, false, 500, pg_catalog.clock_timestamp());

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES (v_sess_closed_unfin_id, v_room_closed_unfin_id, v_closed_unfin_rp_id, 0, 0, 0, 0, 1, 500);

  INSERT INTO public.score_events (session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES (v_sess_closed_unfin_id, v_room_closed_unfin_id, v_closed_unfin_pa_id, v_closed_unfin_rp_id, NULL, v_closed_unfin_sq_id, false, 0, 0, 0, 0, 500);

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.rooms WHERE id = v_room_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.game_sessions WHERE id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.session_questions WHERE session_id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_answers WHERE session_id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE session_id = v_sess_closed_unfin_id) <> 0 THEN
    RAISE EXCEPTION 'Closed room without finished session must deny participant access across room/session/results';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF (SELECT pg_catalog.count(*) FROM public.player_answers WHERE session_id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.player_scores WHERE session_id = v_sess_closed_unfin_id) <> 0
     OR (SELECT pg_catalog.count(*) FROM public.score_events WHERE session_id = v_sess_closed_unfin_id) <> 0 THEN
    RAISE EXCEPTION 'Closed room without finished session must deny round results even to host';
  END IF;
  RESET ROLE;
END;
$$;

ROLLBACK;
