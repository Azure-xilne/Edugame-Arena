-- ============================================================================
-- Sprint 3B.2A — Disposable / Test Database Integrity Verification Script
-- Usage: Run inside a disposable local or staging PostgreSQL database only.
--        Wrapped in BEGIN ... ROLLBACK so zero test data persists.
-- ============================================================================

BEGIN;

-- 1. Verify all 14 approved tables exist and have Row-Level Security enabled
DO $$
DECLARE
  v_expected text[] := ARRAY[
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
  v_rls boolean;
  v_policy_count integer;
BEGIN
  FOREACH v_table IN ARRAY v_expected LOOP
    SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_table
       AND c.relkind = 'r';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Missing table public.%', v_table;
    END IF;

    IF v_rls IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS not enabled on public.%', v_table;
    END IF;

    SELECT COUNT(*)
      INTO v_policy_count
      FROM pg_policies p
     WHERE p.schemaname = 'public'
       AND p.tablename = v_table;

    IF v_policy_count <> 0 THEN
      RAISE EXCEPTION 'Unexpected permissive/incomplete policies found on public.% in Sprint 3B.2A', v_table;
    END IF;
  END LOOP;
END;
$$;

-- 2. Verify schema behavior across FKs, partial unique index, rematch, deferrables,
--    score checks, and profile deletion integrity
DO $$
DECLARE
  v_teacher_id uuid := gen_random_uuid();
  v_player_id uuid := gen_random_uuid();
  v_quiz_id uuid := gen_random_uuid();
  v_quiz_unplayed_id uuid := gen_random_uuid();
  v_q1_id uuid := gen_random_uuid();
  v_q2_id uuid := gen_random_uuid();
  v_q3_id uuid := gen_random_uuid();
  v_q4_id uuid := gen_random_uuid();
  v_q_cascade_id uuid := gen_random_uuid();
  v_opt1_id uuid := gen_random_uuid();
  v_opt2_id uuid := gen_random_uuid();
  v_opt3_id uuid := gen_random_uuid();
  v_opt4_id uuid := gen_random_uuid();
  v_opt5_id uuid := gen_random_uuid();
  v_opt6_id uuid := gen_random_uuid();
  v_opt7_id uuid := gen_random_uuid();
  v_opt8_id uuid := gen_random_uuid();
  v_opt9_id uuid := gen_random_uuid();
  v_opt_c1_id uuid := gen_random_uuid();
  v_opt_c2_id uuid := gen_random_uuid();
  v_room_a_id uuid := gen_random_uuid();
  v_room_b_id uuid := gen_random_uuid();
  v_rp_a_id uuid := gen_random_uuid();
  v_rp_b_id uuid := gen_random_uuid();
  v_team_a_id uuid := gen_random_uuid();
  v_team_b_id uuid := gen_random_uuid();
  v_session_a_id uuid := gen_random_uuid();
  v_sq_a_id uuid := gen_random_uuid();
  v_pa_a_id uuid := gen_random_uuid();
BEGIN
  -- Seed minimal auth.users rows in disposable test DB
  INSERT INTO auth.users (id, instance_id, aud, role, email)
  VALUES
    (v_teacher_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL),
    (v_player_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL);

  INSERT INTO public.profiles (id, last_role_hint, display_name)
  VALUES
    (v_teacher_id, 'guest_teacher', 'Teacher Test'),
    (v_player_id, 'guest_player', 'Player Test');

  INSERT INTO public.quizzes (id, owner_auth_id, title, subject, grade_level, game_mode)
  VALUES
    (v_quiz_id, v_teacher_id, 'Fractions Quiz', 'Mathematics', 'junior_high', 'quick-quiz'),
    (v_quiz_unplayed_id, v_teacher_id, 'Unplayed Draft', 'Science', 'elementary', 'quick-quiz');

  -- Insert questions and matching options (deferred consistency validated at commit / explicit check)
  INSERT INTO public.quiz_questions (id, quiz_id, order_index, question_type, prompt, correct_answer)
  VALUES
    (v_q1_id, v_quiz_id, 0, 'multiple_choice', 'What is 1/2 + 1/2?', to_jsonb(v_opt1_id::text)),
    (v_q2_id, v_quiz_id, 1, 'true_false', '2 is even.', to_jsonb(v_opt3_id::text)),
    (v_q3_id, v_quiz_id, 2, 'multiple_choice', 'Pick a prime number:', to_jsonb(v_opt5_id::text)),
    (v_q4_id, v_quiz_id, 3, 'multiple_choice', 'What is 10 - 3?', to_jsonb(v_opt8_id::text)),
    (v_q_cascade_id, v_quiz_id, 4, 'multiple_choice', 'Temporary cascade check?', to_jsonb(v_opt_c1_id::text));

  INSERT INTO public.question_options (id, question_id, order_index, label, is_correct)
  VALUES
    (v_opt1_id, v_q1_id, 0, '1', true),
    (v_opt2_id, v_q1_id, 1, '2', false),
    (v_opt3_id, v_q2_id, 0, 'True', true),
    (v_opt4_id, v_q2_id, 1, 'False', false),
    (v_opt5_id, v_q3_id, 0, '7', true),
    (v_opt6_id, v_q3_id, 1, '8', false),
    (v_opt7_id, v_q3_id, 2, '9', false),
    (v_opt8_id, v_q4_id, 0, '7', true),
    (v_opt9_id, v_q4_id, 1, '6', false),
    (v_opt_c1_id, v_q_cascade_id, 0, 'Yes', true),
    (v_opt_c2_id, v_q_cascade_id, 1, 'No', false);

  -- Test deferred question reordering (swap 0 <-> 1) and flush all deferred checks
  UPDATE public.quiz_questions SET order_index = 1 WHERE id = v_q1_id;
  UPDATE public.quiz_questions SET order_index = 0 WHERE id = v_q2_id;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- Regression Test A: Moving an option out of a 2-option MCQ leaves OLD.question_id invalid (1 option)
  -- Must fail immediately when deferred triggers are flushed via SET CONSTRAINTS ... IMMEDIATE
  BEGIN
    UPDATE public.question_options
       SET question_id = v_q3_id,
           order_index = 3
     WHERE id = v_opt9_id;

    SET CONSTRAINTS trg_question_options_consistency IMMEDIATE;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected moving option leaving old question with 1 option to fail'
      USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%must have between 2 and 6 options%' THEN
      RAISE EXCEPTION 'Unexpected deferred validation error: %', SQLERRM;
    END IF;
  END;

  SET CONSTRAINTS ALL DEFERRED;

  -- Regression Test B: Moving canonical correct_answer option out of a 3-option MCQ leaves ONLY OLD.question_id inconsistent
  BEGIN
    UPDATE public.question_options
       SET question_id = v_q4_id,
           order_index = 2,
           is_correct = false
     WHERE id = v_opt5_id;

    SET CONSTRAINTS trg_question_options_consistency IMMEDIATE;
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected moving canonical correct option out of old question to fail'
      USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%must match exactly one child option%' THEN
      RAISE EXCEPTION 'Unexpected deferred validation error: %', SQLERRM;
    END IF;
  END;

  SET CONSTRAINTS ALL DEFERRED;

  -- Regression Test C: Moving a non-correct option between two MCQs where BOTH remain valid (3->2 and 2->3) succeeds
  UPDATE public.question_options
     SET question_id = v_q4_id,
         order_index = 2
   WHERE id = v_opt6_id;
  SET CONSTRAINTS trg_question_options_consistency IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- Regression Test D: Cascade deletion of a parent question skips deleted-parent option validation cleanly
  DELETE FROM public.quiz_questions WHERE id = v_q_cascade_id;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;

  -- Create two rooms and test partial unique room_code index
  INSERT INTO public.rooms (id, room_code, quiz_id, host_auth_id, game_mode, competition_mode, status, settings)
  VALUES
    (v_room_a_id, 'EDU42A', v_quiz_id, v_teacher_id, 'quick-quiz', 'team_battle', 'waiting', '{}'::jsonb),
    (v_room_b_id, 'EDU42B', v_quiz_id, v_teacher_id, 'quick-quiz', 'team_battle', 'waiting', '{}'::jsonb);

  -- Duplicate active room code must fail
  BEGIN
    INSERT INTO public.rooms (room_code, quiz_id, host_auth_id, game_mode, status, settings)
    VALUES ('EDU42A', v_quiz_id, v_teacher_id, 'quick-quiz', 'waiting', '{}'::jsonb);
    RAISE EXCEPTION 'Expected duplicate active room_code to fail';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- Complete Room A -> Room B can reuse EDU42A; reactivating Room A with EDU42A must fail
  UPDATE public.rooms SET status = 'completed' WHERE id = v_room_a_id;
  UPDATE public.rooms SET room_code = 'EDU42A' WHERE id = v_room_b_id;

  BEGIN
    UPDATE public.rooms SET status = 'starting' WHERE id = v_room_a_id;
    RAISE EXCEPTION 'Expected rematch reuse of collided room_code to fail';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- Rematch with fresh code succeeds
  UPDATE public.rooms SET room_code = 'EDU42C', status = 'starting' WHERE id = v_room_a_id;

  -- Test cross-room team_members rejection
  INSERT INTO public.room_players (id, room_id, auth_user_id, nickname)
  VALUES
    (v_rp_a_id, v_room_a_id, v_player_id, 'NovaA'),
    (v_rp_b_id, v_room_b_id, v_player_id, 'NovaB');

  INSERT INTO public.teams (id, room_id, name, color, slot_index)
  VALUES
    (v_team_a_id, v_room_a_id, 'Purple A', 'purple', 0),
    (v_team_b_id, v_room_b_id, 'Blue B', 'blue', 1);

  BEGIN
    INSERT INTO public.team_members (team_id, room_id, room_player_id)
    VALUES (v_team_b_id, v_room_a_id, v_rp_a_id);
    RAISE EXCEPTION 'Expected cross-room team_members insert to fail';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO public.team_members (team_id, room_id, room_player_id)
  VALUES (v_team_a_id, v_room_a_id, v_rp_a_id);

  -- Test game_sessions quiz mismatch rejection
  BEGIN
    INSERT INTO public.game_sessions (room_id, quiz_id, host_auth_id, game_mode, competition_mode, total_questions, config_snapshot)
    VALUES (v_room_a_id, v_quiz_unplayed_id, v_teacher_id, 'quick-quiz', 'team_battle', 1, '{}'::jsonb);
    RAISE EXCEPTION 'Expected game_sessions with mismatched quiz_id to fail';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO public.game_sessions (id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, total_questions, config_snapshot)
  VALUES (v_session_a_id, v_room_a_id, v_quiz_id, v_teacher_id, 'quick-quiz', 'team_battle', 'question_active', 1, '{}'::jsonb);

  INSERT INTO public.session_questions (id, session_id, source_question_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at)
  VALUES (v_sq_a_id, v_session_a_id, v_q1_id, 0, 'multiple_choice', 'What is 1/2 + 1/2?', '[]'::jsonb, 1000, 20, now(), now() + interval '20 seconds');

  INSERT INTO public.session_question_keys (session_question_id, correct_answer)
  VALUES (v_sq_a_id, to_jsonb(v_opt1_id::text));

  -- Test player_scores constraint rejection (correct_count > answered_count)
  BEGIN
    INSERT INTO public.player_scores (session_id, room_id, room_player_id, correct_count, answered_count)
    VALUES (v_session_a_id, v_room_a_id, v_rp_a_id, 2, 1);
    RAISE EXCEPTION 'Expected correct_count > answered_count to fail';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES (v_session_a_id, v_room_a_id, v_rp_a_id, 1000, 1, 1, 1, 1, 2000);

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES (v_pa_a_id, v_session_a_id, v_room_a_id, v_sq_a_id, v_rp_a_id, to_jsonb(v_opt1_id::text), true, 2000, clock_timestamp());

  -- Test score_events invalid sum rejection
  BEGIN
    INSERT INTO public.score_events (session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
    VALUES (v_session_a_id, v_room_a_id, v_pa_a_id, v_rp_a_id, v_team_a_id, v_sq_a_id, true, 1000, 100, 0, 999, 2000);
    RAISE EXCEPTION 'Expected mismatched score_events total to fail';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  INSERT INTO public.score_events (session_id, room_id, player_answer_id, room_player_id, team_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES (v_session_a_id, v_room_a_id, v_pa_a_id, v_rp_a_id, v_team_a_id, v_sq_a_id, true, 1000, 100, 0, 1100, 2000);

  -- Test account deletion trigger preserves historical rooms/sessions/scores and removes unplayed draft
  DELETE FROM public.profiles WHERE id = v_teacher_id;

  IF EXISTS (SELECT 1 FROM public.quizzes WHERE id = v_quiz_unplayed_id) THEN
    RAISE EXCEPTION 'Expected unplayed quiz draft to be purged on teacher profile deletion';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.quizzes WHERE id = v_quiz_id AND owner_auth_id IS NULL AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Expected session-referenced quiz to be anonymized and soft-deleted';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.game_sessions WHERE id = v_session_a_id AND host_auth_id IS NULL AND phase = 'finished') THEN
    RAISE EXCEPTION 'Expected hosted session to finish and preserve historical results';
  END IF;
END;
$$;

ROLLBACK;
