-- ============================================================================
-- Sprint 3B.2B-1 — Security Hardening & Negative Integrity Verification Script
-- Usage: Run manually inside a disposable local or staging PostgreSQL 17+ DB.
--        Wrapped in BEGIN ... ROLLBACK so zero test data persists.
-- ============================================================================

BEGIN;

-- 1. Verify empty search_path ('') on all public functions and zero RLS policies
DO $$
DECLARE
  v_expected_functions text[] := ARRAY[
    'fn_set_updated_at',
    'fn_clear_score_event_team_ref',
    'fn_validate_quiz_question_options',
    'fn_validate_quiz_question_on_change',
    'fn_prepare_profile_deletion'
  ];
  v_fn text;
  v_proconfig text[];
  v_policy_count integer;
  v_rls boolean;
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
    'score_events'
  ];
  v_table text;
BEGIN
  FOREACH v_fn IN ARRAY v_expected_functions LOOP
    SELECT p.proconfig
      INTO v_proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = v_fn;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Missing function public.%()', v_fn;
    END IF;

    IF v_proconfig IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.unnest(v_proconfig) AS cfg
       WHERE cfg IN ('search_path=', 'search_path=""')
    ) THEN
      RAISE EXCEPTION 'Function public.%() does not enforce empty search_path (proconfig=%)', v_fn, v_proconfig;
    END IF;

    IF has_function_privilege('anon', format('public.%I()', v_fn), 'EXECUTE')
       OR has_function_privilege('authenticated', format('public.%I()', v_fn), 'EXECUTE')
       OR has_function_privilege('service_role', format('public.%I()', v_fn), 'EXECUTE') THEN
      RAISE EXCEPTION 'Trigger function public.%() still grants EXECUTE to anon/authenticated/service_role', v_fn;
    END IF;
  END LOOP;

  FOREACH v_table IN ARRAY v_expected_tables LOOP
    SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_table
       AND c.relkind = 'r';

    IF v_rls IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS not enabled on public.%', v_table;
    END IF;

    IF has_table_privilege('anon', format('public.%I', v_table), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected anon privilege on public.%', v_table;
    END IF;

    IF NOT has_table_privilege('service_role', format('public.%I', v_table), 'SELECT')
       OR NOT has_table_privilege('service_role', format('public.%I', v_table), 'INSERT')
       OR NOT has_table_privilege('service_role', format('public.%I', v_table), 'UPDATE')
       OR NOT has_table_privilege('service_role', format('public.%I', v_table), 'DELETE') THEN
      RAISE EXCEPTION 'Missing service_role DML privileges on public.%', v_table;
    END IF;

    IF has_table_privilege('service_role', format('public.%I', v_table), 'TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'service_role should not hold TRUNCATE/REFERENCES/TRIGGER on public.%', v_table;
    END IF;
  END LOOP;

  -- Verify authenticated least-privilege boundaries
  IF has_table_privilege('authenticated', 'public.session_question_keys', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'authenticated must have zero privileges on public.session_question_keys';
  END IF;

  IF has_table_privilege('authenticated', 'public.profiles', 'INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'authenticated must not hold INSERT/DELETE/TRUNCATE/REFERENCES/TRIGGER on public.profiles';
  END IF;

  IF has_table_privilege('authenticated', 'public.quizzes', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.quiz_questions', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.question_options', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.rooms', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.room_players', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.teams', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.team_members', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.game_sessions', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.session_questions', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.player_answers', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.player_scores', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.score_events', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'authenticated must not hold direct DML/DDL privileges on RPC/server-owned tables';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.profiles', 'avatar_emoji', 'UPDATE')
     OR NOT has_column_privilege('authenticated', 'public.profiles', 'last_role_hint', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated missing expected column UPDATE privilege on public.profiles';
  END IF;

  IF has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'is_anonymous', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'legacy_guest_teacher_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.profiles', 'updated_at', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated must not hold UPDATE privilege on protected columns of public.profiles';
  END IF;

  SELECT COUNT(*)
    INTO v_policy_count
    FROM pg_policies
   WHERE schemaname = 'public';

  IF v_policy_count <> 0 THEN
    RAISE EXCEPTION 'Expected 0 RLS policies in Sprint 3B.2B-1, found %', v_policy_count;
  END IF;
END;
$$;

-- 2. Audit Sprint 3B.2A negative tests: scoring integrity, true_false bounds,
--    team deletion score_events trigger, and room-only profile deletion
DO $$
DECLARE
  v_teacher_id uuid := gen_random_uuid();
  v_player_id uuid := gen_random_uuid();
  v_quiz_room_only_id uuid := gen_random_uuid();
  v_quiz_draft_id uuid := gen_random_uuid();
  v_quiz_session_id uuid := gen_random_uuid();
  v_q_tf_under_id uuid := gen_random_uuid();
  v_q_tf_over_id uuid := gen_random_uuid();
  v_q_sess_id uuid := gen_random_uuid();
  v_opt_u1_id uuid := gen_random_uuid();
  v_opt_o1_id uuid := gen_random_uuid();
  v_opt_o2_id uuid := gen_random_uuid();
  v_opt_o3_id uuid := gen_random_uuid();
  v_opt_s1_id uuid := gen_random_uuid();
  v_opt_s2_id uuid := gen_random_uuid();
  v_room_unplayed_id uuid := gen_random_uuid();
  v_room_played_id uuid := gen_random_uuid();
  v_rp_id uuid := gen_random_uuid();
  v_team_id uuid := gen_random_uuid();
  v_session_id uuid := gen_random_uuid();
  v_sq_id uuid := gen_random_uuid();
  v_pa_id uuid := gen_random_uuid();
  v_se_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email)
  VALUES
    (v_teacher_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL),
    (v_player_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL);

  INSERT INTO public.profiles (id, last_role_hint, display_name)
  VALUES
    (v_teacher_id, 'guest_teacher', 'Negative Test Teacher'),
    (v_player_id, 'guest_player', 'Negative Test Player');

  INSERT INTO public.quizzes (id, owner_auth_id, title, subject, grade_level, game_mode)
  VALUES
    (v_quiz_room_only_id, v_teacher_id, 'Room Referenced Quiz', 'Science', 'elementary', 'quick-quiz'),
    (v_quiz_draft_id, v_teacher_id, 'Unreferenced Draft Quiz', 'History', 'junior_high', 'quick-quiz'),
    (v_quiz_session_id, v_teacher_id, 'Session Referenced Quiz', 'Math', 'senior_high', 'quick-quiz');

  -- Negative Test 1: true_false with 1 option (< 2) must fail deferred trigger
  BEGIN
    INSERT INTO public.quiz_questions (id, quiz_id, order_index, question_type, prompt, correct_answer)
    VALUES (v_q_tf_under_id, v_quiz_draft_id, 0, 'true_false', 'Water boils at 100C?', to_jsonb(v_opt_u1_id::text));

    INSERT INTO public.question_options (id, question_id, order_index, label, is_correct)
    VALUES (v_opt_u1_id, v_q_tf_under_id, 0, 'True', true);

    SET CONSTRAINTS trg_question_options_consistency, trg_quiz_questions_consistency IMMEDIATE;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected true_false with 1 option to fail'
      USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%must have exactly 2 options%' THEN
      RAISE EXCEPTION 'Unexpected error for true_false (<2 options): %', SQLERRM;
    END IF;
  END;

  SET CONSTRAINTS ALL DEFERRED;

  -- Negative Test 2: true_false with 3 options (> 2) must fail deferred trigger
  BEGIN
    INSERT INTO public.quiz_questions (id, quiz_id, order_index, question_type, prompt, correct_answer)
    VALUES (v_q_tf_over_id, v_quiz_draft_id, 1, 'true_false', 'Earth is flat?', to_jsonb(v_opt_o2_id::text));

    INSERT INTO public.question_options (id, question_id, order_index, label, is_correct)
    VALUES
      (v_opt_o1_id, v_q_tf_over_id, 0, 'True', false),
      (v_opt_o2_id, v_q_tf_over_id, 1, 'False', true),
      (v_opt_o3_id, v_q_tf_over_id, 2, 'Maybe', false);

    SET CONSTRAINTS trg_question_options_consistency, trg_quiz_questions_consistency IMMEDIATE;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected true_false with 3 options to fail'
      USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%must have exactly 2 options%' THEN
      RAISE EXCEPTION 'Unexpected error for true_false (>2 options): %', SQLERRM;
    END IF;
  END;

  -- Restore deferred mode for valid setup
  SET CONSTRAINTS ALL DEFERRED;

  INSERT INTO public.quiz_questions (id, quiz_id, order_index, question_type, prompt, correct_answer)
  VALUES (v_q_sess_id, v_quiz_session_id, 0, 'true_false', '2 + 2 = 4?', to_jsonb(v_opt_s1_id::text));

  INSERT INTO public.question_options (id, question_id, order_index, label, is_correct)
  VALUES
    (v_opt_s1_id, v_q_sess_id, 0, 'True', true),
    (v_opt_s2_id, v_q_sess_id, 1, 'False', false);

  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  INSERT INTO public.rooms (id, room_code, quiz_id, host_auth_id, game_mode, competition_mode, status, settings)
  VALUES
    (v_room_unplayed_id, 'RMUNP2', v_quiz_room_only_id, v_teacher_id, 'quick-quiz', 'individual', 'waiting', '{}'::jsonb),
    (v_room_played_id, 'SESS23', v_quiz_session_id, v_teacher_id, 'quick-quiz', 'team_battle', 'in_progress', '{}'::jsonb);

  INSERT INTO public.room_players (id, room_id, auth_user_id, nickname)
  VALUES (v_rp_id, v_room_played_id, v_player_id, 'Verifier');

  INSERT INTO public.teams (id, room_id, name, color, slot_index)
  VALUES (v_team_id, v_room_played_id, 'Blue Wave', 'blue', 0);

  INSERT INTO public.game_sessions (id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, total_questions, config_snapshot)
  VALUES (v_session_id, v_room_played_id, v_quiz_session_id, v_teacher_id, 'quick-quiz', 'team_battle', 'question_active', 1, '{}'::jsonb);

  INSERT INTO public.session_questions (id, session_id, source_question_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at)
  VALUES (v_sq_id, v_session_id, v_q_sess_id, 0, 'true_false', '2 + 2 = 4?', '[]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '20 seconds');

  -- Negative Test 3: player_scores current_streak > max_streak must fail
  BEGIN
    INSERT INTO public.player_scores (session_id, room_id, room_player_id, current_streak, max_streak)
    VALUES (v_session_id, v_room_played_id, v_rp_id, 3, 2);
    RAISE EXCEPTION 'Expected current_streak > max_streak to fail';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES (v_session_id, v_room_played_id, v_rp_id, 0, 0, 0, 0, 1, 5000);

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES (v_pa_id, v_session_id, v_room_played_id, v_sq_id, v_rp_id, to_jsonb(v_opt_s2_id::text), false, 5000, pg_catalog.clock_timestamp());

  -- Negative Test 4: score_events is_correct = false with total_points_awarded > 0 must fail
  BEGIN
    INSERT INTO public.score_events (session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
    VALUES (v_session_id, v_room_played_id, v_pa_id, v_rp_id, v_team_id, v_sq_id, false, 100, 0, 0, 100, 5000);
    RAISE EXCEPTION 'Expected is_correct = false with positive total_points_awarded to fail';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO public.score_events (id, session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES (v_se_id, v_session_id, v_room_played_id, v_pa_id, v_rp_id, v_team_id, v_sq_id, false, 0, 0, 0, 0, 5000);

  -- Verify BEFORE DELETE trigger clears score_events.team_id to NULL when team is deleted
  DELETE FROM public.teams WHERE id = v_team_id;

  IF NOT EXISTS (SELECT 1 FROM public.score_events WHERE id = v_se_id AND team_id IS NULL) THEN
    RAISE EXCEPTION 'Expected trg_teams_clear_score_event_team to clear score_events.team_id to NULL';
  END IF;

  -- Negative Test 5: Profile deletion must NOT hard-delete quiz referenced ONLY by an unplayed room (0 sessions)
  DELETE FROM public.profiles WHERE id = v_teacher_id;

  IF EXISTS (SELECT 1 FROM public.quizzes WHERE id = v_quiz_draft_id) THEN
    RAISE EXCEPTION 'Expected completely unreferenced draft quiz to be hard-deleted';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.quizzes
     WHERE id = v_quiz_room_only_id
       AND owner_auth_id IS NULL
       AND deleted_at IS NOT NULL
       AND status = 'archived'
  ) THEN
    RAISE EXCEPTION 'Expected room-only referenced quiz (0 sessions) to be archived and anonymized';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.rooms
     WHERE id = v_room_unplayed_id
       AND status = 'closed'
       AND host_auth_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Expected unplayed room to be closed and anonymized on host deletion';
  END IF;
END;
$$;

ROLLBACK;
