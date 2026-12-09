-- ============================================================================
-- Sprint 3B.2G — Solo V1 Assignments & Self-Paced Play Verification Script
-- Usage: Single-session functional, RLS, privilege, account-deletion & edge-case
--        verification for disposable local or staging PostgreSQL 17+ after
--        applying Migrations 01-11. Wrapped in BEGIN ... ROLLBACK.
-- Note: True multi-connection overlap tests (#9, #10, #12/#13/#16 concurrent
--       races) MUST be executed separately via:
--       supabase/tests/concurrent_solo_assignment_harness.mjs
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Metadata, Privileges, R4 Advisory Key Determinism & Policies Audit
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn_sigs text[] := ARRAY[
    'public.fn_generate_assignment_code()',
    'private.fn_solo_attempt_advisory_key(uuid,uuid)',
    'private.fn_calculate_quick_quiz_score(boolean,integer,integer,integer,integer,boolean,boolean)',
    'public.create_quiz_assignment(uuid,uuid,text,timestamptz,timestamptz,integer,jsonb)',
    'public.update_assignment_status(uuid,uuid,public.assignment_status)',
    'public.open_quiz_assignment(text)',
    'public.start_assignment_attempt(uuid,uuid,text,text)',
    'public.submit_solo_answer(uuid,uuid,uuid,jsonb)',
    'public.advance_solo_question(uuid,uuid,integer)',
    'public.complete_solo_attempt(uuid,uuid)',
    'public.get_solo_attempt_state(uuid)',
    'public.get_assignment_results(uuid)'
  ];
  v_sig text;
  v_secdef boolean;
  v_proconfig text[];
  v_rls boolean;
  v_tbl text;
  v_k1 bigint;
  v_k2 bigint;
  v_k3 bigint;
  v_id_a uuid := '550e8400-e29b-41d4-a716-446655440000';
  v_id_b uuid := '123e4567-e89b-12d3-a456-426614174000';
BEGIN
  FOREACH v_sig IN ARRAY v_fn_sigs LOOP
    SELECT p.prosecdef, p.proconfig
      INTO v_secdef, v_proconfig
      FROM pg_proc p
     WHERE p.oid = v_sig::regprocedure;

    IF v_secdef IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Function % must be SECURITY DEFINER', v_sig;
    END IF;

    IF v_proconfig IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.unnest(v_proconfig) AS cfg
       WHERE cfg IN ('search_path=', 'search_path=""')
    ) THEN
      RAISE EXCEPTION 'Function % must enforce empty search_path (got %)', v_sig, v_proconfig;
    END IF;

    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon must not hold EXECUTE on %', v_sig;
    END IF;
  END LOOP;

  -- Internal helpers: zero EXECUTE for authenticated or service_role
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_generate_assignment_code()',
    'private.fn_solo_attempt_advisory_key(uuid,uuid)',
    'private.fn_calculate_quick_quiz_score(boolean,integer,integer,integer,integer,boolean,boolean)'
  ] LOOP
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Internal helper % must remain uncallable by authenticated/service_role', v_sig;
    END IF;
  END LOOP;

  -- Server-only RPCs: service_role ONLY
  FOREACH v_sig IN ARRAY ARRAY[
    'public.create_quiz_assignment(uuid,uuid,text,timestamptz,timestamptz,integer,jsonb)',
    'public.update_assignment_status(uuid,uuid,public.assignment_status)',
    'public.start_assignment_attempt(uuid,uuid,text,text)',
    'public.submit_solo_answer(uuid,uuid,uuid,jsonb)',
    'public.advance_solo_question(uuid,uuid,integer)',
    'public.complete_solo_attempt(uuid,uuid)'
  ] LOOP
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated must not hold EXECUTE on server RPC %', v_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role missing EXECUTE on %', v_sig;
    END IF;
  END LOOP;

  -- Client read RPCs: authenticated ONLY
  FOREACH v_sig IN ARRAY ARRAY[
    'public.open_quiz_assignment(text)',
    'public.get_solo_attempt_state(uuid)',
    'public.get_assignment_results(uuid)'
  ] LOOP
    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated missing EXECUTE on %', v_sig;
    END IF;
    IF has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role should not hold EXECUTE on client RPC %', v_sig;
    END IF;
  END LOOP;

  -- Verify RLS & least-privilege table grants
  FOREACH v_tbl IN ARRAY ARRAY['quiz_assignments', 'quiz_assignment_attempts'] LOOP
    SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_tbl
       AND c.relkind = 'r';

    IF v_rls IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS must be enabled on public.%', v_tbl;
    END IF;
    IF has_table_privilege('anon', format('public.%I', v_tbl), 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'anon must have zero privileges on public.%', v_tbl;
    END IF;
    IF has_table_privilege('authenticated', format('public.%I', v_tbl), 'INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'authenticated must not have direct DML on public.%', v_tbl;
    END IF;
  END LOOP;

  -- Test #16 (static): R4 advisory lock conversion determinism & full signed bigint exercise
  v_k1 := private.fn_solo_attempt_advisory_key(v_id_a, v_id_b);
  v_k2 := private.fn_solo_attempt_advisory_key(v_id_a, v_id_b);
  v_k3 := private.fn_solo_attempt_advisory_key(v_id_b, v_id_a);
  IF v_k1 <> v_k2 OR v_k1 = v_k3 THEN
    RAISE EXCEPTION 'Advisory key conversion determinism check failed (% vs % / %)', v_k1, v_k2, v_k3;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(v_k1);
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Functional, Security, Lifecycle, Expiration, Retry & Account-Deletion Tests
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_teacher uuid := gen_random_uuid();
  v_other_teacher uuid := gen_random_uuid();
  v_student_1 uuid := gen_random_uuid();
  v_student_2 uuid := gen_random_uuid();
  v_student_del uuid := gen_random_uuid();
  v_teacher_del uuid := gen_random_uuid();

  v_quiz_ready jsonb;
  v_quiz_ready_id uuid;
  v_q0_correct text;
  v_q0_wrong text;
  v_q1_correct text;

  v_quiz_draft jsonb;
  v_quiz_draft_id uuid;

  v_quiz_tdel jsonb;
  v_quiz_tdel_id uuid;
  v_quiz_tdel_empty jsonb;
  v_quiz_tdel_empty_id uuid;
  v_tdel_q0_correct text;

  v_assign_1 jsonb;
  v_assign_1_id uuid;
  v_assign_1_code text;

  v_assign_unlim jsonb;
  v_assign_unlim_id uuid;

  v_assign_exp jsonb;
  v_assign_exp_id uuid;

  v_assign_tdel_empty jsonb;
  v_assign_tdel_empty_id uuid;
  v_assign_tdel_active jsonb;
  v_assign_tdel_active_id uuid;

  v_open_s1 jsonb;
  v_start_1 jsonb;
  v_start_dup jsonb;
  v_attempt_1_id uuid;
  v_q0_sq_id uuid;
  v_q1_sq_id uuid;

  v_state_active jsonb;
  v_submit_0 jsonb;
  v_submit_0_retry jsonb;
  v_state_review jsonb;
  v_adv_1 jsonb;
  v_adv_1_retry jsonb;
  v_submit_1 jsonb;
  v_complete_1 jsonb;
  v_complete_dup jsonb;
  v_results_t1 jsonb;

  v_start_u1 jsonb;
  v_comp_u1 jsonb;
  v_start_u2 jsonb;
  v_start_s2 jsonb;
  v_start_exp jsonb;
  v_start_sdel jsonb;
  v_start_tdel_active jsonb;

  v_hidden_count integer;
  v_keys_denied boolean := false;
  v_err_caught boolean := false;

  v_start_resume_rev jsonb;
  v_assign_timed jsonb;
  v_assign_timed_id uuid;
  v_start_timed jsonb;
  v_timed_q0_id uuid;
  v_timed_q1_id uuid;
  v_timed_sub_0 jsonb;
  v_timed_adv_1 jsonb;
  v_timed_sub_1 jsonb;
  v_assign_shuf jsonb;
  v_assign_shuf_id uuid;
  v_start_shuf jsonb;
  v_shuf_q0_id uuid;
  v_shuf_q0_prompt text;
  v_shuf_q0_ans text;
  v_assign_edit_bad jsonb;
  v_assign_edit_bad_id uuid;
  v_quiz_edit jsonb;
  v_quiz_edit_id uuid;
  v_term_sub_res jsonb;
  v_term_sub_retry jsonb;
  v_term_start_res jsonb;
  v_term_adv_res jsonb;
  v_term_comp_res jsonb;
  v_persisted_status text;
  v_persisted_streak integer;
  v_quiz_timed3 jsonb;
  v_quiz_timed3_id uuid;
  v_t3_q0_correct text;
  v_assign_timed_adv jsonb;
  v_start_timed_adv jsonb;
  v_timed_adv_step1 jsonb;
  v_timed_adv_step2 jsonb;
  v_quiz_bad_mode jsonb;
  v_quiz_bad_mode_id uuid;
  v_quiz_edit_mode jsonb;
  v_quiz_edit_mode_id uuid;
  v_assign_edit_mode jsonb;
BEGIN
  -- Seed anonymous auth users
  INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
  VALUES
    (v_teacher, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_other_teacher, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_student_1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_student_2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_student_del, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_teacher_del, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true);

  -- Create profiles and teacher quizzes via authenticated RPCs
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Teacher Alpha', '👩‍🏫', 'guest_teacher', NULL);

  v_quiz_ready := public.save_quiz($q${
    "title": "Solo Math Quiz",
    "subject": "Math",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "multiple_choice",
        "prompt": "What is 2 + 2?",
        "points": 1000,
        "timeLimitSeconds": 20,
        "explanation": "2 plus 2 equals 4.",
        "options": [
          {"id": "opt_a", "label": "3"},
          {"id": "opt_b", "label": "4"}
        ],
        "correctAnswer": "opt_b"
      },
      {
        "type": "true_false",
        "prompt": "5 is greater than 3.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "explanation": "Five exceeds three.",
        "options": [
          {"id": "tf_t", "label": "True"},
          {"id": "tf_f", "label": "False"}
        ],
        "correctAnswer": "tf_t"
      }
    ]
  }$q$::jsonb);
  v_quiz_ready_id := (v_quiz_ready->>'id')::uuid;
  v_q0_wrong := v_quiz_ready->'questions'->0->'options'->0->>'id';
  v_q0_correct := v_quiz_ready->'questions'->0->'options'->1->>'id';
  v_q1_correct := v_quiz_ready->'questions'->1->'options'->0->>'id';

  v_quiz_draft := public.save_quiz($q${
    "title": "Draft Only Quiz",
    "subject": "Science",
    "gradeLevel": "elementary",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "draft",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Water boils at 100C.",
        "points": 500,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_draft_id := (v_quiz_draft->>'id')::uuid;

  PERFORM set_config('request.jwt.claim.sub', v_other_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_teacher::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Teacher Beta', '👨‍🏫', 'guest_teacher', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_1::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Student One', '🦊', 'guest_player', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_student_2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_2::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Student Two', '🐼', 'guest_player', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_student_del::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_del::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Student Delete', '🚀', 'guest_player', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_teacher_del::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_del::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Teacher Delete', '📚', 'guest_teacher', NULL);
  v_quiz_tdel := public.save_quiz($q${
    "title": "Deletable Teacher Quiz",
    "subject": "History",
    "gradeLevel": "senior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Earth orbits the Sun.",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_tdel_id := (v_quiz_tdel->>'id')::uuid;
  v_tdel_q0_correct := v_quiz_tdel->'questions'->0->'options'->0->>'id';

  v_quiz_tdel_empty := public.save_quiz($q${
    "title": "Deletable Unattempted Quiz",
    "subject": "Art",
    "gradeLevel": "elementary",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Blue is a primary color.",
        "points": 500,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_tdel_empty_id := (v_quiz_tdel_empty->>'id')::uuid;

  RESET ROLE;

  -- Test #1 & #2: Assignment creation, ownership checks, draft reject, code uniqueness
  BEGIN
    PERFORM public.create_quiz_assignment(v_other_teacher, v_quiz_ready_id);
    RAISE EXCEPTION 'Expected ownership error 42501';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_quiz_draft_id);
    RAISE EXCEPTION 'Expected quiz_not_ready error P0001';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
  END;

  v_assign_1 := public.create_quiz_assignment(v_teacher, v_quiz_ready_id);
  v_assign_1_id := (v_assign_1->>'assignmentId')::uuid;
  v_assign_1_code := v_assign_1->>'assignmentCode';

  IF v_assign_1->>'status' <> 'active'
     OR (v_assign_1->>'maxAttempts')::integer <> 1
     OR (v_assign_1->'settings'->>'enforceQuestionTimer')::boolean <> false THEN
    RAISE EXCEPTION 'Unexpected default assignment policy values: %', v_assign_1;
  END IF;

  -- Unlimited attempts (explicit NULL)
  v_assign_unlim := public.create_quiz_assignment(v_teacher, v_quiz_ready_id, 'Unlimited Practice', NULL, NULL, NULL);
  v_assign_unlim_id := (v_assign_unlim->>'assignmentId')::uuid;
  IF v_assign_unlim->>'maxAttempts' IS NOT NULL
     OR (v_assign_unlim->>'assignmentCode') = v_assign_1_code THEN
    RAISE EXCEPTION 'Expected NULL maxAttempts and distinct code';
  END IF;

  -- Test #3 & #11 (Pre-start RLS anti-enumeration): Student cannot SELECT unstarted assignment
  PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  SELECT COUNT(*) INTO v_hidden_count FROM public.quiz_assignments WHERE id = v_assign_1_id;
  IF v_hidden_count <> 0 THEN
    RAISE EXCEPTION 'Unstarted assignment must not be directly enumerable via RLS';
  END IF;

  v_open_s1 := public.open_quiz_assignment(v_assign_1_code);
  IF NOT (v_open_s1->>'canStartNewAttempt')::boolean OR (v_open_s1->>'questionCount')::integer <> 2 THEN
    RAISE EXCEPTION 'Student open_quiz_assignment failed: %', v_open_s1;
  END IF;
  RESET ROLE;

  -- Test #6: Start attempt #1 & duplicate-start idempotent resume
  v_start_1 := public.start_assignment_attempt(v_student_1, v_assign_1_id, 'FoxStudent', '🦊');
  v_attempt_1_id := (v_start_1->>'attemptId')::uuid;
  v_q0_sq_id := (v_start_1->'question'->>'sessionQuestionId')::uuid;
  IF (v_start_1->>'resumed')::boolean <> false OR (v_start_1->'question'->>'closesAt') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected new untimed Q0 start: %', v_start_1;
  END IF;

  v_start_dup := public.start_assignment_attempt(v_student_1, v_assign_1_id, 'FoxStudent', '🦊');
  IF (v_start_dup->>'resumed')::boolean <> true OR (v_start_dup->>'attemptId')::uuid <> v_attempt_1_id THEN
    RAISE EXCEPTION 'Duplicate start must resume attempt #1 idempotently: %', v_start_dup;
  END IF;

  -- Test #11 & #3: Key isolation + participant Opsi A during question_active + cross-student block
  PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM 1 FROM public.session_question_keys;
    v_keys_denied := false;
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_keys_denied := true;
  END;
  IF NOT v_keys_denied THEN
    RAISE EXCEPTION 'authenticated must receive 42501 on session_question_keys';
  END IF;

  SELECT COUNT(*) INTO v_hidden_count FROM public.session_questions WHERE session_id = (v_start_1->>'sessionId')::uuid;
  IF v_hidden_count <> 1 THEN
    RAISE EXCEPTION 'Expected only Q0 visible via RLS during question_active, got %', v_hidden_count;
  END IF;

  SELECT COUNT(*) INTO v_hidden_count FROM public.player_scores WHERE session_id = (v_start_1->>'sessionId')::uuid;
  IF v_hidden_count <> 0 THEN
    RAISE EXCEPTION 'player_scores must remain hidden during question_active (Opsi A)';
  END IF;

  v_state_active := public.get_solo_attempt_state(v_attempt_1_id);
  IF (v_state_active->>'review') IS NOT NULL OR (v_state_active->>'score') IS NOT NULL THEN
    RAISE EXCEPTION 'Active attempt state leaked review/score prematurely: %', v_state_active;
  END IF;

  -- Student 2 cannot open Student 1 attempt state
  PERFORM set_config('request.jwt.claim.sub', v_student_2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_2::text, 'role', 'authenticated')::text, true);
  v_err_caught := false;
  BEGIN
    PERFORM public.get_solo_attempt_state(v_attempt_1_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Student 2 must not access Student 1 attempt state';
  END IF;
  RESET ROLE;

  -- Pause/Close assignment mid-attempt; existing attempt continues & finishes!
  PERFORM public.update_assignment_status(v_teacher, v_assign_1_id, 'closed'::public.assignment_status);

  -- Test #7 & #8: Submit Q0 answer, verify immediate feedback, & test dropped-response retry
  v_submit_0 := public.submit_solo_answer(v_student_1, v_attempt_1_id, v_q0_sq_id, to_jsonb(v_q0_correct));
  IF NOT (v_submit_0->>'isCorrect')::boolean
     OR (v_submit_0->>'totalPointsAwarded')::integer <> 1000
     OR (v_submit_0->>'phase') <> 'question_review' THEN
    RAISE EXCEPTION 'Unexpected Q0 submission result: %', v_submit_0;
  END IF;

  v_submit_0_retry := public.submit_solo_answer(v_student_1, v_attempt_1_id, v_q0_sq_id, to_jsonb(v_q0_wrong));
  IF NOT (v_submit_0_retry->>'alreadySubmitted')::boolean
     OR NOT (v_submit_0_retry->>'isCorrect')::boolean
     OR (v_submit_0_retry->>'totalScore')::integer <> 1000 THEN
    RAISE EXCEPTION 'Dropped-response retry altered score or failed idempotency: %', v_submit_0_retry;
  END IF;

  -- Refresh during question_review
  PERFORM set_config('request.jwt.claim.sub', v_student_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_state_review := public.get_solo_attempt_state(v_attempt_1_id);
  IF v_state_review->'review'->>'correctAnswer' <> v_q0_correct THEN
    RAISE EXCEPTION 'Review state failed after refresh: %', v_state_review;
  END IF;
  RESET ROLE;

  -- Advance Q0 -> Q1 + idempotent advance retry
  v_adv_1 := public.advance_solo_question(v_student_1, v_attempt_1_id, 0);
  v_q1_sq_id := (v_adv_1->'question'->>'sessionQuestionId')::uuid;
  IF (v_adv_1->>'currentQuestionIndex')::integer <> 1 OR (v_adv_1->>'alreadyAdvanced')::boolean THEN
    RAISE EXCEPTION 'Unexpected advance result: %', v_adv_1;
  END IF;

  v_adv_1_retry := public.advance_solo_question(v_student_1, v_attempt_1_id, 0);
  IF NOT (v_adv_1_retry->>'alreadyAdvanced')::boolean OR (v_adv_1_retry->'question'->>'sessionQuestionId')::uuid <> v_q1_sq_id THEN
    RAISE EXCEPTION 'Advance retry did not return same Q1 idempotently: %', v_adv_1_retry;
  END IF;

  -- Answer Q1 (streak 2 -> +10% = 1100 pts -> total 2100) + Complete + Retry Complete
  v_submit_1 := public.submit_solo_answer(v_student_1, v_attempt_1_id, v_q1_sq_id, to_jsonb(v_q1_correct));
  IF (v_submit_1->>'streakBonus')::integer <> 100 OR (v_submit_1->>'totalScore')::integer <> 2100 THEN
    RAISE EXCEPTION 'Unexpected streak bonus scoring on Q1: %', v_submit_1;
  END IF;

  v_complete_1 := public.complete_solo_attempt(v_student_1, v_attempt_1_id);
  IF (v_complete_1->>'status') <> 'completed' OR (v_complete_1->>'totalScore')::integer <> 2100 THEN
    RAISE EXCEPTION 'Completion failed: %', v_complete_1;
  END IF;

  v_complete_dup := public.complete_solo_attempt(v_student_1, v_attempt_1_id);
  IF NOT (v_complete_dup->>'alreadyCompleted')::boolean OR (v_complete_dup->>'totalScore')::integer <> 2100 THEN
    RAISE EXCEPTION 'Completion retry failed idempotency: %', v_complete_dup;
  END IF;

  -- Reactivate assignment -> Test #4: Enforce max_attempts = 1 rejects 2nd attempt
  PERFORM public.update_assignment_status(v_teacher, v_assign_1_id, 'active'::public.assignment_status);
  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_student_1, v_assign_1_id, 'FoxStudent', '🦊');
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Expected max_attempts_reached on 2nd attempt';
  END IF;

  -- Independent 2nd student succeeds on same assignment
  v_start_s2 := public.start_assignment_attempt(v_student_2, v_assign_1_id, 'PandaStudent', '🐼');
  IF (v_start_s2->>'attemptNumber')::integer <> 1 THEN
    RAISE EXCEPTION 'Student 2 should start at attempt #1: %', v_start_s2;
  END IF;

  -- Teacher inspects results; verifies Student 1 score visible and Student 2 in_progress score NULL (Opsi A)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_results_t1 := public.get_assignment_results(v_assign_1_id);
  IF (v_results_t1->>'totalAttempts')::integer <> 2 OR (v_results_t1->>'completedAttempts')::integer <> 1 THEN
    RAISE EXCEPTION 'Unexpected teacher results summary: %', v_results_t1;
  END IF;
  RESET ROLE;

  -- Test #5: Unlimited attempts allows >1 attempt sequentially
  v_start_u1 := public.start_assignment_attempt(v_student_1, v_assign_unlim_id, 'FoxStudent', '🦊');
  PERFORM public.submit_solo_answer(v_student_1, (v_start_u1->>'attemptId')::uuid, (v_start_u1->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q0_correct));
  v_adv_1 := public.advance_solo_question(v_student_1, (v_start_u1->>'attemptId')::uuid, 0);
  PERFORM public.submit_solo_answer(v_student_1, (v_start_u1->>'attemptId')::uuid, (v_adv_1->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q1_correct));
  v_comp_u1 := public.complete_solo_attempt(v_student_1, (v_start_u1->>'attemptId')::uuid);
  v_start_u2 := public.start_assignment_attempt(v_student_1, v_assign_unlim_id, 'FoxStudent', '🦊');
  IF (v_start_u2->>'attemptNumber')::integer <> 2 THEN
    RAISE EXCEPTION 'Unlimited assignment should permit attempt #2 cleanly: %', v_start_u2;
  END IF;

  -- Test #14: Due-date behavior (started before due_at finishes; new attempt after due_at rejects)
  v_assign_exp := public.create_quiz_assignment(
    v_teacher,
    v_quiz_ready_id,
    'Short Window Quiz',
    pg_catalog.clock_timestamp() - interval '10 minutes',
    pg_catalog.clock_timestamp() + interval '5 minutes',
    3
  );
  v_assign_exp_id := (v_assign_exp->>'assignmentId')::uuid;
  v_start_exp := public.start_assignment_attempt(v_student_1, v_assign_exp_id, 'FoxStudent', '🦊');
  -- Simulate due_at now in the past
  UPDATE public.quiz_assignments SET due_at = pg_catalog.clock_timestamp() - interval '1 second' WHERE id = v_assign_exp_id;

  -- Existing in-progress attempt still submits, advances, and completes after due_at!
  PERFORM public.submit_solo_answer(v_student_1, (v_start_exp->>'attemptId')::uuid, (v_start_exp->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q0_correct));
  v_adv_1 := public.advance_solo_question(v_student_1, (v_start_exp->>'attemptId')::uuid, 0);
  PERFORM public.submit_solo_answer(v_student_1, (v_start_exp->>'attemptId')::uuid, (v_adv_1->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q1_correct));
  PERFORM public.complete_solo_attempt(v_student_1, (v_start_exp->>'attemptId')::uuid);

  -- New attempt after due_at MUST reject
  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_student_1, v_assign_exp_id, 'FoxStudent', '🦊');
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Expired assignment must reject new attempts after due_at';
  END IF;

  -- Test #13: Student account deletion during active attempt preserves rows & anonymizes cleanly
  v_start_sdel := public.start_assignment_attempt(v_student_del, v_assign_1_id, 'DoomedStudent', '🚀');
  PERFORM public.anonymize_and_prepare_account_deletion(v_student_del);
  DELETE FROM public.profiles WHERE id = v_student_del;
  IF NOT EXISTS (
    SELECT 1 FROM public.quiz_assignment_attempts
     WHERE id = (v_start_sdel->>'attemptId')::uuid
       AND student_auth_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Student hard deletion must set student_auth_id=NULL and preserve attempt history';
  END IF;

  -- Test #12 & #15: Teacher deletion with 0-attempt quiz/assignment (CASCADE) + active attempt
  v_assign_tdel_empty := public.create_quiz_assignment(v_teacher_del, v_quiz_tdel_empty_id, 'Empty Assign');
  v_assign_tdel_empty_id := (v_assign_tdel_empty->>'assignmentId')::uuid;
  v_assign_tdel_active := public.create_quiz_assignment(v_teacher_del, v_quiz_tdel_id, 'Active Assign');
  v_assign_tdel_active_id := (v_assign_tdel_active->>'assignmentId')::uuid;
  v_start_tdel_active := public.start_assignment_attempt(v_student_1, v_assign_tdel_active_id, 'FoxStudent', '🦊');

  DELETE FROM public.profiles WHERE id = v_teacher_del;

  IF EXISTS (SELECT 1 FROM public.quizzes WHERE id = v_quiz_tdel_empty_id)
     OR EXISTS (SELECT 1 FROM public.quiz_assignments WHERE id = v_assign_tdel_empty_id) THEN
    RAISE EXCEPTION 'Unattempted quiz and empty assignment must cascade cleanly on teacher deletion';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.quiz_assignments
     WHERE id = v_assign_tdel_active_id
       AND teacher_auth_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Attempted assignment must persist with teacher_auth_id=NULL after teacher deletion';
  END IF;

  -- CRITICAL-01: Termination repair via submit_solo_answer MUST persist 'expired' in DB
  v_term_sub_res := public.submit_solo_answer(
    v_student_1,
    (v_start_tdel_active->>'attemptId')::uuid,
    (v_start_tdel_active->'question'->>'sessionQuestionId')::uuid,
    to_jsonb(v_tdel_q0_correct)
  );
  IF NOT (v_term_sub_res->>'terminated')::boolean
     OR (v_term_sub_res->>'reason') <> 'attempt_terminated'
     OR (v_term_sub_res->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'Expected structured termination response on submit_solo_answer: %', v_term_sub_res;
  END IF;

  SELECT status INTO v_persisted_status
    FROM public.quiz_assignment_attempts
   WHERE id = (v_start_tdel_active->>'attemptId')::uuid;
  IF v_persisted_status <> 'expired' THEN
    RAISE EXCEPTION 'CRITICAL-01 regression: expected persisted status=expired, got %', v_persisted_status;
  END IF;

  -- Repeated termination calls behave consistently and never reactivate
  v_term_adv_res := public.advance_solo_question(v_student_1, (v_start_tdel_active->>'attemptId')::uuid, 0);
  v_term_comp_res := public.complete_solo_attempt(v_student_1, (v_start_tdel_active->>'attemptId')::uuid);
  IF NOT (v_term_adv_res->>'terminated')::boolean
     OR (v_term_adv_res->>'status') <> 'expired'
     OR NOT (v_term_comp_res->>'terminated')::boolean
     OR (v_term_comp_res->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'Repeated advance/complete on expired attempt must return terminated=true/expired';
  END IF;

  -- Verify start_assignment_attempt, advance_solo_question, & complete_solo_attempt each persist 'expired' independently
  -- PLUS MEDIUM-01: terminated attempt that ALREADY had Q0 submitted must return terminated=true, NOT alreadySubmitted=true
  v_start_s2 := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  PERFORM public.submit_solo_answer(
    v_student_2,
    (v_start_s2->>'attemptId')::uuid,
    (v_start_s2->'question'->>'sessionQuestionId')::uuid,
    to_jsonb(v_q0_correct)
  );
  -- Simulate room closure terminating active attempt after Q0 was answered
  UPDATE public.rooms SET status = 'closed'::public.room_status WHERE id = (v_start_s2->>'roomId')::uuid;

  v_term_sub_retry := public.submit_solo_answer(
    v_student_2,
    (v_start_s2->>'attemptId')::uuid,
    (v_start_s2->'question'->>'sessionQuestionId')::uuid,
    to_jsonb(v_q0_correct)
  );
  IF NOT (v_term_sub_retry->>'terminated')::boolean OR (v_term_sub_retry->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'MEDIUM-01 failure: retry on terminated attempt must return terminated=true: %', v_term_sub_retry;
  END IF;
  SELECT status INTO v_persisted_status FROM public.quiz_assignment_attempts WHERE id = (v_start_s2->>'attemptId')::uuid;
  IF v_persisted_status <> 'expired' THEN
    RAISE EXCEPTION 'Expected persisted expired after MEDIUM-01 retry, got %', v_persisted_status;
  END IF;

  -- Also verify advance_solo_question, complete_solo_attempt, & start_assignment_attempt each persist 'expired' directly
  v_start_u1 := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  UPDATE public.rooms SET status = 'closed'::public.room_status WHERE id = (v_start_u1->>'roomId')::uuid;
  v_term_start_res := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  IF NOT (v_term_start_res->>'terminated')::boolean OR (v_term_start_res->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'start_assignment_attempt termination repair failed: %', v_term_start_res;
  END IF;
  SELECT status INTO v_persisted_status FROM public.quiz_assignment_attempts WHERE id = (v_start_u1->>'attemptId')::uuid;
  IF v_persisted_status <> 'expired' THEN
    RAISE EXCEPTION 'start_assignment_attempt did not persist expired: %', v_persisted_status;
  END IF;

  v_start_u1 := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  UPDATE public.rooms SET status = 'closed'::public.room_status WHERE id = (v_start_u1->>'roomId')::uuid;
  v_term_adv_res := public.advance_solo_question(v_student_2, (v_start_u1->>'attemptId')::uuid, 0);
  IF NOT (v_term_adv_res->>'terminated')::boolean OR (v_term_adv_res->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'advance_solo_question termination repair failed: %', v_term_adv_res;
  END IF;
  SELECT status INTO v_persisted_status FROM public.quiz_assignment_attempts WHERE id = (v_start_u1->>'attemptId')::uuid;
  IF v_persisted_status <> 'expired' THEN
    RAISE EXCEPTION 'advance_solo_question did not persist expired: %', v_persisted_status;
  END IF;

  v_start_u1 := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  UPDATE public.rooms SET status = 'closed'::public.room_status WHERE id = (v_start_u1->>'roomId')::uuid;
  v_term_comp_res := public.complete_solo_attempt(v_student_2, (v_start_u1->>'attemptId')::uuid);
  IF NOT (v_term_comp_res->>'terminated')::boolean OR (v_term_comp_res->>'status') <> 'expired' THEN
    RAISE EXCEPTION 'complete_solo_attempt termination repair failed: %', v_term_comp_res;
  END IF;
  SELECT status INTO v_persisted_status FROM public.quiz_assignment_attempts WHERE id = (v_start_u1->>'attemptId')::uuid;
  IF v_persisted_status <> 'expired' THEN
    RAISE EXCEPTION 'complete_solo_attempt did not persist expired: %', v_persisted_status;
  END IF;

  -- MEDIUM-02: Resume payload parity during question_review via start_assignment_attempt
  v_start_u1 := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  PERFORM public.submit_solo_answer(
    v_student_2,
    (v_start_u1->>'attemptId')::uuid,
    (v_start_u1->'question'->>'sessionQuestionId')::uuid,
    to_jsonb(v_q0_correct)
  );
  v_start_resume_rev := public.start_assignment_attempt(v_student_2, v_assign_unlim_id, 'PandaStudent', '🐼');
  IF NOT (v_start_resume_rev->>'resumed')::boolean
     OR (v_start_resume_rev->>'phase') <> 'question_review'
     OR v_start_resume_rev->'review'->>'correctAnswer' <> v_q0_correct
     OR (v_start_resume_rev->'score'->>'totalScore')::integer <> 1000 THEN
    RAISE EXCEPTION 'MEDIUM-02 resume in question_review lacked review/score parity: %', v_start_resume_rev;
  END IF;

  -- MEDIUM-04 Checks:
  -- A. teacher_cannot_attempt authorization (42501)
  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_teacher, v_assign_unlim_id, 'TeacherTry', '🎓');
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Teacher must be rejected from starting attempt on own assignment (42501)';
  END IF;

  -- B. Runtime execution of server-only mutation RPCs MUST fail for role authenticated
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_quiz_ready_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'authenticated must fail at runtime on create_quiz_assignment';
  END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.submit_solo_answer(v_student_2, (v_start_u1->>'attemptId')::uuid, (v_start_u1->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q0_correct));
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'authenticated must fail at runtime on submit_solo_answer';
  END IF;
  RESET ROLE;

  -- C. Solo/non-solo isolation: unknown option UUID rejected (22023) & cross-student submit rejected (42501)
  v_err_caught := false;
  BEGIN
    PERFORM public.submit_solo_answer(v_student_1, (v_start_u1->>'attemptId')::uuid, (v_start_u1->'question'->>'sessionQuestionId')::uuid, to_jsonb(v_q0_correct));
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Other student must be rejected from submit_solo_answer (42501)';
  END IF;

  -- Finish v_start_u1 on Q1 with bogus UUID first -> 22023
  v_timed_adv_1 := public.advance_solo_question(v_student_2, (v_start_u1->>'attemptId')::uuid, 0);
  v_err_caught := false;
  BEGIN
    PERFORM public.submit_solo_answer(
      v_student_2,
      (v_start_u1->>'attemptId')::uuid,
      (v_timed_adv_1->'question'->>'sessionQuestionId')::uuid,
      pg_catalog.to_jsonb(gen_random_uuid()::text)
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Invalid option UUID must fail 22023';
  END IF;

  -- D. Timed mode, grace window, deadline expiration, & MEDIUM-03 timeout streak reset
  v_assign_timed := public.create_quiz_assignment(
    v_teacher,
    v_quiz_ready_id,
    'Timed Solo Mode',
    NULL,
    NULL,
    5,
    '{"enforceQuestionTimer":true,"enableSpeedBonus":true,"enableStreakBonus":true}'::jsonb
  );
  v_assign_timed_id := (v_assign_timed->>'assignmentId')::uuid;
  v_start_timed := public.start_assignment_attempt(v_student_2, v_assign_timed_id, 'TimedS2', '🐼');
  v_timed_q0_id := (v_start_timed->'question'->>'sessionQuestionId')::uuid;
  IF (v_start_timed->'question'->>'closesAt') IS NULL THEN
    RAISE EXCEPTION 'Timed mode must populate closesAt on Q0';
  END IF;

  -- Simulate response inside 500ms grace window (accepted with speedBonus = 0, streak = 1)
  UPDATE public.session_questions
     SET started_at = pg_catalog.clock_timestamp() - interval '20 seconds',
         closes_at = pg_catalog.clock_timestamp() - interval '200 milliseconds'
   WHERE id = v_timed_q0_id;

  v_timed_sub_0 := public.submit_solo_answer(v_student_2, (v_start_timed->>'attemptId')::uuid, v_timed_q0_id, to_jsonb(v_q0_correct));
  IF (v_timed_sub_0->>'speedBonus')::integer <> 0 OR (v_timed_sub_0->>'currentStreak')::integer <> 1 THEN
    RAISE EXCEPTION '500ms grace submission should award 0 speedBonus and increment streak: %', v_timed_sub_0;
  END IF;

  -- Advance to Q1, let Q1 expire past 500ms grace, verify deadline_expired then complete resets streak to 0 (MEDIUM-03)
  v_timed_adv_1 := public.advance_solo_question(v_student_2, (v_start_timed->>'attemptId')::uuid, 0);
  v_timed_q1_id := (v_timed_adv_1->'question'->>'sessionQuestionId')::uuid;
  UPDATE public.session_questions
     SET started_at = pg_catalog.clock_timestamp() - interval '16 seconds',
         closes_at = pg_catalog.clock_timestamp() - interval '700 milliseconds'
   WHERE id = v_timed_q1_id;

  v_err_caught := false;
  BEGIN
    PERFORM public.submit_solo_answer(v_student_2, (v_start_timed->>'attemptId')::uuid, v_timed_q1_id, to_jsonb(v_q1_correct));
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Expired question timer past 500ms grace must raise deadline_expired';
  END IF;

  -- Complete timed session past unanswered Q1 deadline -> must succeed AND reset current_streak to 0!
  PERFORM public.complete_solo_attempt(v_student_2, (v_start_timed->>'attemptId')::uuid);
  SELECT ps.current_streak INTO v_persisted_streak
    FROM public.player_scores ps
   WHERE ps.session_id = (v_start_timed->>'sessionId')::uuid;
  IF v_persisted_streak <> 0 THEN
    RAISE EXCEPTION 'MEDIUM-03 failure: completing past unanswered timed question must reset current_streak to 0 (got %)', v_persisted_streak;
  END IF;
  SELECT status INTO v_persisted_status
    FROM public.quiz_assignment_attempts
   WHERE id = (v_start_timed->>'attemptId')::uuid;
  IF v_persisted_status <> 'completed' THEN
    RAISE EXCEPTION 'Expected persisted status=completed after timed completion, got %', v_persisted_status;
  END IF;

  -- Verify advance_solo_question past unanswered timed middle question resets persisted current_streak to 0 (MEDIUM-03)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_quiz_timed3 := public.save_quiz($q${
    "title": "Timed 3Q Advance Streak Quiz",
    "subject": "Math",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "1 + 1 = 2.",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      },
      {
        "type": "true_false",
        "prompt": "2 + 2 = 4.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      },
      {
        "type": "true_false",
        "prompt": "3 + 3 = 6.",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_timed3_id := (v_quiz_timed3->>'id')::uuid;
  v_t3_q0_correct := v_quiz_timed3->'questions'->0->'options'->0->>'id';
  RESET ROLE;

  v_assign_timed_adv := public.create_quiz_assignment(
    v_teacher,
    v_quiz_timed3_id,
    'Timed Advance Streak Test',
    NULL,
    NULL,
    2,
    '{"enforceQuestionTimer":true,"enableSpeedBonus":false,"enableStreakBonus":true}'::jsonb
  );
  v_start_timed_adv := public.start_assignment_attempt(v_student_2, (v_assign_timed_adv->>'assignmentId')::uuid, 'AdvS2', '🐼');
  -- Answer Q0 cleanly -> current_streak becomes 1
  PERFORM public.submit_solo_answer(
    v_student_2,
    (v_start_timed_adv->>'attemptId')::uuid,
    (v_start_timed_adv->'question'->>'sessionQuestionId')::uuid,
    to_jsonb(v_t3_q0_correct)
  );
  v_timed_adv_step1 := public.advance_solo_question(v_student_2, (v_start_timed_adv->>'attemptId')::uuid, 0);
  -- Expire Q1 past 500ms grace
  UPDATE public.session_questions
     SET started_at = pg_catalog.clock_timestamp() - interval '16 seconds',
         closes_at = pg_catalog.clock_timestamp() - interval '700 milliseconds'
   WHERE id = (v_timed_adv_step1->'question'->>'sessionQuestionId')::uuid;

  v_timed_adv_step2 := public.advance_solo_question(v_student_2, (v_start_timed_adv->>'attemptId')::uuid, 1);
  IF (v_timed_adv_step2->>'currentQuestionIndex')::integer <> 2 THEN
    RAISE EXCEPTION 'Expected advance_solo_question past timed Q1 to reach Q2: %', v_timed_adv_step2;
  END IF;
  SELECT ps.current_streak INTO v_persisted_streak
    FROM public.player_scores ps
   WHERE ps.session_id = (v_start_timed_adv->>'sessionId')::uuid;
  IF v_persisted_streak <> 0 THEN
    RAISE EXCEPTION 'MEDIUM-03 failure: advancing past unanswered timed Q1 must reset current_streak to 0 (got %)', v_persisted_streak;
  END IF;

  -- E. Shuffle questions & options with valid grading
  v_assign_shuf := public.create_quiz_assignment(
    v_teacher,
    v_quiz_ready_id,
    'Shuffled Solo',
    NULL,
    NULL,
    2,
    '{"shuffleQuestions":true,"shuffleOptions":true}'::jsonb
  );
  v_assign_shuf_id := (v_assign_shuf->>'assignmentId')::uuid;
  v_start_shuf := public.start_assignment_attempt(v_student_2, v_assign_shuf_id, 'ShufS2', '🐼');
  v_shuf_q0_id := (v_start_shuf->'question'->>'sessionQuestionId')::uuid;
  v_shuf_q0_prompt := v_start_shuf->'question'->>'prompt';
  v_shuf_q0_ans := CASE WHEN v_shuf_q0_prompt = 'What is 2 + 2?' THEN v_q0_correct ELSE v_q1_correct END;
  v_timed_sub_1 := public.submit_solo_answer(v_student_2, (v_start_shuf->>'attemptId')::uuid, v_shuf_q0_id, to_jsonb(v_shuf_q0_ans));
  IF NOT (v_timed_sub_1->>'isCorrect')::boolean THEN
    RAISE EXCEPTION 'Shuffled question/options grading mismatch: %', v_timed_sub_1;
  END IF;

  -- F. HIGH-02: Quiz modified to unsupported question type after assignment rejects new start (22023)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_quiz_edit := public.save_quiz($q${
    "title": "Editable Quiz For H02",
    "subject": "CS",
    "gradeLevel": "senior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Initially valid question.",
        "points": 500,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_edit_id := (v_quiz_edit->>'id')::uuid;
  RESET ROLE;

  v_assign_edit_bad := public.create_quiz_assignment(v_teacher, v_quiz_edit_id, 'Pre-Edit Assign');
  v_assign_edit_bad_id := (v_assign_edit_bad->>'assignmentId')::uuid;

  -- Teacher edits quiz to add unsupported short_answer question (valid save_quiz payload with correctAnswer)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.save_quiz(jsonb_build_object(
    'id', v_quiz_edit_id,
    'title', 'Editable Quiz For H02',
    'subject', 'CS',
    'gradeLevel', 'senior_high',
    'gameMode', 'quick-quiz',
    'competitionMode', 'individual',
    'status', 'ready',
    'questions', jsonb_build_array(
      jsonb_build_object(
        'type', 'short_answer',
        'prompt', 'Capital of France?',
        'points', 500,
        'timeLimitSeconds', 20,
        'correctAnswer', jsonb_build_array('Paris')
      )
    )
  ));
  RESET ROLE;

  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_student_1, v_assign_edit_bad_id, 'FoxS1', '🦊');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'HIGH-02 regression: start_assignment_attempt must reject quiz edited to short_answer';
  END IF;

  -- Also verify unsupported game_mode rejection in BOTH create_quiz_assignment and start_assignment_attempt
  -- (Updated from 'true-false' to 'memory-match' so test remains valid after Migration 12 enables true-false)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_quiz_bad_mode := public.save_quiz($q${
    "title": "Unsupported Game Mode Quiz",
    "subject": "CS",
    "gradeLevel": "senior_high",
    "gameMode": "memory-match",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Sky is blue.",
        "points": 500,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_bad_mode_id := (v_quiz_bad_mode->>'id')::uuid;

  v_quiz_edit_mode := public.save_quiz($q${
    "title": "Editable Game Mode Quiz",
    "subject": "CS",
    "gradeLevel": "senior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Initially quick-quiz.",
        "points": 500,
        "timeLimitSeconds": 20,
        "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}],
        "correctAnswer": "t"
      }
    ]
  }$q$::jsonb);
  v_quiz_edit_mode_id := (v_quiz_edit_mode->>'id')::uuid;
  RESET ROLE;

  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_quiz_bad_mode_id, 'Bad Mode Assign');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'create_quiz_assignment must reject non-quick-quiz game_mode (22023)';
  END IF;

  v_assign_edit_mode := public.create_quiz_assignment(v_teacher, v_quiz_edit_mode_id, 'Pre-Mode-Edit Assign');
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.save_quiz(jsonb_build_object(
    'id', v_quiz_edit_mode_id,
    'title', 'Editable Game Mode Quiz',
    'subject', 'CS',
    'gradeLevel', 'senior_high',
    'gameMode', 'memory-match',
    'competitionMode', 'individual',
    'status', 'ready',
    'questions', jsonb_build_array(
      jsonb_build_object(
        'type', 'true_false',
        'prompt', 'Updated to unsupported memory-match mode.',
        'points', 500,
        'timeLimitSeconds', 20,
        'options', jsonb_build_array(
          jsonb_build_object('id', 't', 'label', 'True'),
          jsonb_build_object('id', 'f', 'label', 'False')
        ),
        'correctAnswer', 't'
      )
    )
  ));
  RESET ROLE;

  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_student_1, (v_assign_edit_mode->>'assignmentId')::uuid, 'FoxS1', '🦊');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'HIGH-02 regression: start_assignment_attempt must reject quiz edited to unsupported game_mode (22023)';
  END IF;

  -- G. Soft-deleted quiz rejected by open_quiz_assignment (P0002) and start_assignment_attempt (P0001)
  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.soft_delete_quiz(v_quiz_edit_id);

  v_err_caught := false;
  BEGIN
    PERFORM public.open_quiz_assignment(v_assign_edit_bad->>'assignmentCode');
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Soft-deleted quiz must be rejected by open_quiz_assignment';
  END IF;
  RESET ROLE;

  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_student_1, v_assign_edit_bad_id, 'FoxS1', '🦊');
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Soft-deleted quiz must be rejected by start_assignment_attempt';
  END IF;
END;
$$;

ROLLBACK;
