-- ============================================================================
-- Sprint 4A.2B — Migration 12 Deep Verification Script
-- Covers:
--   1. Metadata, SECURITY DEFINER, empty search_path, owner parity, & grants.
--   2. Quick Quiz normal mixed MC + TF (create, open, start, advance, F5, complete).
--   3. True or False E2E (create, open, start, resume active & review, advance &
--      idempotent retry, F5 resume, complete, Teacher Results, attempt limits).
--   4. Multiple Choice rejection on True or False & planned mode rejection.
--   5. Metadata & modeConfig secret-key sanitization + session_question_keys isolation.
--   6. Authorization, ownership, and direct privilege denials (42501).
-- Wrapped strictly in BEGIN ... ROLLBACK (never leaves persisted test rows).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Metadata, SECURITY DEFINER, empty search_path, Owner Parity & Grants
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_service_only text[] := ARRAY[
    'public.create_quiz_assignment(uuid,uuid,text,timestamptz,timestamptz,integer,jsonb)',
    'public.start_assignment_attempt(uuid,uuid,text,text)',
    'public.advance_solo_question(uuid,uuid,integer)'
  ];
  v_auth_only text[] := ARRAY[
    'public.open_quiz_assignment(text)',
    'public.get_solo_attempt_state(uuid)'
  ];
  v_private_helpers text[] := ARRAY[
    'private.fn_validate_solo_v1_quiz_mode(public.game_mode,uuid)',
    'private.fn_sanitize_solo_public_object(jsonb,integer)'
  ];
  v_sig text;
  v_secdef boolean;
  v_proconfig text[];
  v_owner oid;
  v_expected_owner oid;
BEGIN
  SELECT p.proowner
    INTO v_expected_owner
    FROM pg_proc p
   WHERE p.oid = 'public.create_quiz_assignment(uuid,uuid,text,timestamptz,timestamptz,integer,jsonb)'::regprocedure;

  FOREACH v_sig IN ARRAY v_service_only || v_auth_only || v_private_helpers LOOP
    SELECT p.prosecdef, p.proconfig, p.proowner
      INTO v_secdef, v_proconfig, v_owner
      FROM pg_proc p
     WHERE p.oid = v_sig::regprocedure;

    IF v_secdef IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Function % must be SECURITY DEFINER', v_sig;
    END IF;

    IF v_owner IS DISTINCT FROM v_expected_owner THEN
      RAISE EXCEPTION 'Function % owner (%) differs from expected Migration 12 owner (%)',
        v_sig, v_owner, v_expected_owner;
    END IF;

    IF v_proconfig IS NULL OR NOT EXISTS (
      SELECT 1
        FROM pg_catalog.unnest(v_proconfig) AS cfg
       WHERE cfg IN ('search_path=', 'search_path=""')
    ) THEN
      RAISE EXCEPTION 'Function % must enforce empty search_path (got %)', v_sig, v_proconfig;
    END IF;
  END LOOP;

  -- Private helpers must have zero PUBLIC/anon/authenticated/service_role EXECUTE grants
  FOREACH v_sig IN ARRAY v_private_helpers LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Private helper % must not grant EXECUTE to roles', v_sig;
    END IF;
  END LOOP;

  -- Mutation RPCs must remain service_role ONLY
  FOREACH v_sig IN ARRAY v_service_only LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Server-only RPC % leaked EXECUTE to anon/authenticated', v_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Server-only RPC % missing service_role EXECUTE', v_sig;
    END IF;
  END LOOP;

  -- Client read RPCs must remain authenticated ONLY
  FOREACH v_sig IN ARRAY v_auth_only LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Authenticated read RPC % leaked EXECUTE to anon', v_sig;
    END IF;
    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Authenticated read RPC % missing authenticated EXECUTE', v_sig;
    END IF;
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Functional, Metadata Security, Resume, Retry, Ownership & Regression Suite
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_teacher uuid := gen_random_uuid();
  v_other_teacher uuid := gen_random_uuid();
  v_student uuid := gen_random_uuid();
  v_other_student uuid := gen_random_uuid();

  v_tf_mixed_quiz jsonb;
  v_tf_mixed_quiz_id uuid;
  v_tf_quiz jsonb;
  v_tf_quiz_id uuid;
  v_tf_q0_true text;
  v_tf_q1_false text;
  v_planned_quiz jsonb;
  v_planned_quiz_id uuid;

  v_qq_quiz jsonb;
  v_qq_quiz_id uuid;
  v_qq_q0_correct text;
  v_qq_q1_correct text;

  v_tf_assign jsonb;
  v_tf_assign_id uuid;
  v_tf_assign_code text;
  v_qq_assign jsonb;
  v_qq_assign_id uuid;
  v_qq_assign_code text;

  v_open_tf jsonb;
  v_start_tf jsonb;
  v_resume_tf_active jsonb;
  v_resume_tf_review jsonb;
  v_tf_attempt_id uuid;
  v_tf_sq0_id uuid;
  v_state_tf_active jsonb;
  v_sub_tf_0 jsonb;
  v_adv_tf_1 jsonb;
  v_adv_tf_1_retry jsonb;
  v_tf_sq1_id uuid;
  v_sub_tf_1 jsonb;
  v_state_tf_resume jsonb;
  v_comp_tf jsonb;
  v_results_tf jsonb;

  v_open_qq jsonb;
  v_start_qq jsonb;
  v_qq_attempt_id uuid;
  v_qq_sq0_id uuid;
  v_sub_qq_0 jsonb;
  v_adv_qq_1 jsonb;
  v_qq_sq1_id uuid;
  v_sub_qq_1 jsonb;
  v_state_qq_resume jsonb;
  v_comp_qq jsonb;

  v_err_caught boolean := false;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
  VALUES
    (v_teacher, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_other_teacher, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_student, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_other_student, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true);

  PERFORM set_config('request.jwt.claim.sub', v_other_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Other Teacher', '🦉', 'guest_teacher', NULL);

  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Teacher 4A2B', '🧑‍🏫', 'guest_teacher', NULL);

  -- Quiz 1: true-false mode mistakenly containing multiple_choice (must fail assignment)
  v_tf_mixed_quiz := public.save_quiz($q${
    "title": "Mixed TF Invalid",
    "subject": "Science",
    "gradeLevel": "junior_high",
    "gameMode": "true-false",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "multiple_choice",
        "prompt": "Water boils at what temperature at sea level?",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [
          {"id": "a", "label": "90C"},
          {"id": "b", "label": "100C"}
        ],
        "correctAnswer": "b"
      }
    ]
  }$q$::jsonb);
  v_tf_mixed_quiz_id := (v_tf_mixed_quiz->>'id')::uuid;

  -- Quiz 2: valid True or False quiz with synthetic secret keys inside modeConfig & metadata
  -- (to verify fn_sanitize_solo_public_object strips sensitive keys while keeping safe fields)
  v_tf_quiz := public.save_quiz($q${
    "title": "Solar System True or False",
    "subject": "Astronomy",
    "gradeLevel": "junior_high",
    "gameMode": "true-false",
    "competitionMode": "individual",
    "status": "ready",
    "modeConfig": {
      "uiVariant": "fact_check",
      "secret": "MUST_NOT_LEAK",
      "nested": { "answerKey": "NESTED_SECRET", "displayTag": "space" }
    },
    "questions": [
      {
        "type": "true_false",
        "prompt": "Venus is the hottest planet in our solar system.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "explanation": "Thick CO2 causes extreme greenhouse heating.",
        "metadata": {
          "difficulty": "medium",
          "correctAnswer": "LEAKED_IF_NOT_STRIPPED",
          "answer_key": "SECRET_KEY",
          "nested": { "solution": "MUST_BE_STRIPPED", "hintCategory": "planet" }
        },
        "options": [
          {"id": "tf1_t", "label": "True"},
          {"id": "tf1_f", "label": "False"}
        ],
        "correctAnswer": "tf1_t"
      },
      {
        "type": "true_false",
        "prompt": "Mercury has two moons.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "explanation": "Mercury has zero natural moons.",
        "metadata": { "difficulty": "easy" },
        "options": [
          {"id": "tf2_t", "label": "True"},
          {"id": "tf2_f", "label": "False"}
        ],
        "correctAnswer": "tf2_f"
      }
    ]
  }$q$::jsonb);
  v_tf_quiz_id := (v_tf_quiz->>'id')::uuid;
  v_tf_q0_true := v_tf_quiz->'questions'->0->'options'->0->>'id';
  v_tf_q1_false := v_tf_quiz->'questions'->1->'options'->1->>'id';

  -- Quiz 3: unsupported planned mode (memory-match)
  v_planned_quiz := public.save_quiz($q${
    "title": "Memory Draft",
    "subject": "Biology",
    "gradeLevel": "elementary",
    "gameMode": "memory-match",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "true_false",
        "prompt": "Cells are living units.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "options": [
          {"id": "m_t", "label": "True"},
          {"id": "m_f", "label": "False"}
        ],
        "correctAnswer": "m_t"
      }
    ]
  }$q$::jsonb);
  v_planned_quiz_id := (v_planned_quiz->>'id')::uuid;

  -- Quiz 4: Quick Quiz regression baseline (mixed MC + TF)
  v_qq_quiz := public.save_quiz($q${
    "title": "Quick Quiz Regression",
    "subject": "Math",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "type": "multiple_choice",
        "prompt": "What is 6 x 7?",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [
          {"id": "qq_a", "label": "36"},
          {"id": "qq_b", "label": "42"}
        ],
        "correctAnswer": "qq_b"
      },
      {
        "type": "true_false",
        "prompt": "10 is even.",
        "points": 1000,
        "timeLimitSeconds": 15,
        "options": [
          {"id": "qq_t", "label": "True"},
          {"id": "qq_f", "label": "False"}
        ],
        "correctAnswer": "qq_t"
      }
    ]
  }$q$::jsonb);
  v_qq_quiz_id := (v_qq_quiz->>'id')::uuid;
  v_qq_q0_correct := v_qq_quiz->'questions'->0->'options'->1->>'id';
  v_qq_q1_correct := v_qq_quiz->'questions'->1->'options'->0->>'id';

  -- Direct authenticated calls to service_role RPCs & private helpers must fail with 42501
  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_tf_quiz_id, 'Blocked Direct Call', NULL, NULL, 1, '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'authenticated role must not invoke create_quiz_assignment directly';
  END IF;

  -- Switch to service_role
  RESET ROLE;
  SET LOCAL ROLE service_role;

  -- Non-owner teacher cannot create assignment (42501)
  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_other_teacher, v_tf_quiz_id, 'Hijack Attempt', NULL, NULL, 1, '{}'::jsonb);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Non-owner teacher must be rejected with 42501';
  END IF;

  -- Reject true-false quiz containing multiple_choice question
  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_tf_mixed_quiz_id, 'Should Fail MC', NULL, NULL, 1, '{}'::jsonb);
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM LIKE '%unsupported_question_type%' THEN
      v_err_caught := true;
    END IF;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'create_quiz_assignment must reject multiple_choice inside true-false quiz';
  END IF;

  -- Reject unsupported game mode (memory-match)
  v_err_caught := false;
  BEGIN
    PERFORM public.create_quiz_assignment(v_teacher, v_planned_quiz_id, 'Should Fail Planned', NULL, NULL, 1, '{}'::jsonb);
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM LIKE '%unsupported_game_mode%' THEN
      v_err_caught := true;
    END IF;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'create_quiz_assignment must reject unsupported planned game modes';
  END IF;

  -- Create True or False assignment (passing shuffleOptions: true -> must force false!)
  v_tf_assign := public.create_quiz_assignment(
    v_teacher,
    v_tf_quiz_id,
    'Astronomy Fact Check',
    NULL,
    NULL,
    2,
    '{"enforceQuestionTimer": true, "enableSpeedBonus": true, "enableStreakBonus": true, "shuffleQuestions": false, "shuffleOptions": true}'::jsonb
  );
  v_tf_assign_id := (v_tf_assign->>'assignmentId')::uuid;
  v_tf_assign_code := v_tf_assign->>'assignmentCode';

  IF v_tf_assign->>'gameMode' <> 'true-false' THEN
    RAISE EXCEPTION 'Expected gameMode true-false on create_quiz_assignment, got %', v_tf_assign->>'gameMode';
  END IF;
  IF COALESCE((v_tf_assign->'settings'->>'shuffleOptions')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'true-false must force shuffleOptions = false';
  END IF;

  -- Create Quick Quiz regression assignment
  v_qq_assign := public.create_quiz_assignment(
    v_teacher,
    v_qq_quiz_id,
    'Math Regression',
    NULL,
    NULL,
    1,
    '{"enforceQuestionTimer": false, "shuffleOptions": true}'::jsonb
  );
  v_qq_assign_id := (v_qq_assign->>'assignmentId')::uuid;
  v_qq_assign_code := v_qq_assign->>'assignmentCode';
  IF v_qq_assign->>'gameMode' <> 'quick-quiz' THEN
    RAISE EXCEPTION 'Expected gameMode quick-quiz on regression assignment';
  END IF;

  -- Teacher cannot start own assignment attempt (42501)
  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_teacher, v_tf_assign_id, 'Teacher Self', '🧑‍🏫');
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Teacher must not start student attempt on own assignment';
  END IF;

  -- Student opens True or False assignment (check modeConfig secret stripping too)
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Student 4A2B', '🚀', 'guest_player', NULL);

  v_open_tf := public.open_quiz_assignment(v_tf_assign_code);
  IF v_open_tf->>'gameMode' <> 'true-false'
     OR pg_catalog.jsonb_typeof(v_open_tf->'modeConfig') IS DISTINCT FROM 'object'
     OR (v_open_tf->'modeConfig'->>'secret') IS NOT NULL
     OR (v_open_tf->'modeConfig'->'nested'->>'answerKey') IS NOT NULL
     OR (v_open_tf->'modeConfig'->>'uiVariant') IS DISTINCT FROM 'fact_check' THEN
    RAISE EXCEPTION 'open_quiz_assignment metadata sanitization or gameMode failed: %', v_open_tf;
  END IF;

  -- Start True or False attempt via service_role
  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_start_tf := public.start_assignment_attempt(v_student, v_tf_assign_id, 'Student 4A2B', '🚀');
  v_tf_attempt_id := (v_start_tf->>'attemptId')::uuid;
  v_tf_sq0_id := (v_start_tf->'question'->>'sessionQuestionId')::uuid;

  IF v_start_tf->>'gameMode' <> 'true-false'
     OR (v_start_tf->'configSnapshot'->>'gameMode') <> 'true-false'
     OR (v_start_tf->'question'->'metadata'->>'correctAnswer') IS NOT NULL
     OR (v_start_tf->'question'->'metadata'->>'answer_key') IS NOT NULL
     OR (v_start_tf->'question'->'metadata'->'nested'->>'solution') IS NOT NULL
     OR (v_start_tf->'question'->'metadata'->>'difficulty') IS DISTINCT FROM 'medium' THEN
    RAISE EXCEPTION 'start_assignment_attempt failed sanitization or gameMode propagation';
  END IF;
  IF (v_start_tf->>'review') IS NOT NULL OR (v_start_tf->>'score') IS NOT NULL THEN
    RAISE EXCEPTION 'Active question must keep review & score NULL';
  END IF;

  -- Resume via start_assignment_attempt while STILL in question_active
  v_resume_tf_active := public.start_assignment_attempt(v_student, v_tf_assign_id, 'Student 4A2B', '🚀');
  IF COALESCE((v_resume_tf_active->>'resumed')::boolean, false) IS NOT TRUE
     OR v_resume_tf_active->>'gameMode' <> 'true-false'
     OR (v_resume_tf_active->>'review') IS NOT NULL THEN
    RAISE EXCEPTION 'start_assignment_attempt active resume check failed';
  END IF;

  -- Verify authenticated direct query on session_question_keys is denied (42501) + get_solo_attempt_state F5 active
  RESET ROLE;
  SET LOCAL ROLE authenticated;
  v_err_caught := false;
  BEGIN
    PERFORM * FROM public.session_question_keys LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'authenticated must never select from session_question_keys';
  END IF;

  v_state_tf_active := public.get_solo_attempt_state(v_tf_attempt_id);
  IF v_state_tf_active->>'gameMode' <> 'true-false'
     OR (v_state_tf_active->'question'->'metadata'->>'correctAnswer') IS NOT NULL
     OR (v_state_tf_active->>'review') IS NOT NULL THEN
    RAISE EXCEPTION 'get_solo_attempt_state active check failed for true-false';
  END IF;

  -- Verify other student cannot read, submit, or advance student 1 attempt (42501)
  PERFORM set_config('request.jwt.claim.sub', v_other_student::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_student::text, 'role', 'authenticated')::text, true);
  PERFORM public.upsert_my_profile('Intruder', '🦊', 'guest_player', NULL);
  v_err_caught := false;
  BEGIN
    PERFORM public.get_solo_attempt_state(v_tf_attempt_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Cross-student get_solo_attempt_state must fail with 42501';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_err_caught := false;
  BEGIN
    PERFORM public.advance_solo_question(v_other_student, v_tf_attempt_id, 0);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Cross-student advance_solo_question must fail with 42501';
  END IF;

  -- Student 1 submits Q0 -> verify start_assignment_attempt resume in question_review
  v_sub_tf_0 := public.submit_solo_answer(v_student, v_tf_attempt_id, v_tf_sq0_id, to_jsonb(v_tf_q0_true));
  IF (v_sub_tf_0->>'isCorrect')::boolean IS NOT TRUE OR (v_sub_tf_0->>'totalScore')::integer <= 0 THEN
    RAISE EXCEPTION 'Expected correct scored True/False submission on Q0';
  END IF;

  v_resume_tf_review := public.start_assignment_attempt(v_student, v_tf_assign_id, 'Student 4A2B', '🚀');
  IF COALESCE((v_resume_tf_review->>'resumed')::boolean, false) IS NOT TRUE
     OR v_resume_tf_review->>'gameMode' <> 'true-false'
     OR (v_resume_tf_review->'review'->>'isCorrect')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'start_assignment_attempt question_review resume check failed';
  END IF;

  -- Advance to Q1 + verify idempotent retry on expectedIndex = 0
  v_adv_tf_1 := public.advance_solo_question(v_student, v_tf_attempt_id, 0);
  IF v_adv_tf_1->>'gameMode' <> 'true-false'
     OR COALESCE((v_adv_tf_1->>'alreadyAdvanced')::boolean, true) IS NOT FALSE
     OR pg_catalog.jsonb_typeof(v_adv_tf_1->'question'->'metadata') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'advance_solo_question did not propagate gameMode/metadata cleanly';
  END IF;

  v_adv_tf_1_retry := public.advance_solo_question(v_student, v_tf_attempt_id, 0);
  IF v_adv_tf_1_retry->>'gameMode' <> 'true-false'
     OR COALESCE((v_adv_tf_1_retry->>'alreadyAdvanced')::boolean, false) IS NOT TRUE
     OR (v_adv_tf_1_retry->'question'->>'sessionQuestionId') <> (v_adv_tf_1->'question'->>'sessionQuestionId') THEN
    RAISE EXCEPTION 'advance_solo_question idempotent retry failed';
  END IF;

  v_tf_sq1_id := (v_adv_tf_1->'question'->>'sessionQuestionId')::uuid;
  v_sub_tf_1 := public.submit_solo_answer(v_student, v_tf_attempt_id, v_tf_sq1_id, to_jsonb(v_tf_q1_false));
  IF (v_sub_tf_1->>'isCorrect')::boolean IS NOT TRUE OR (v_sub_tf_1->>'currentStreak')::integer <> 2 THEN
    RAISE EXCEPTION 'Expected streak 2 after second correct True/False submission';
  END IF;

  -- Simulate F5 reload during question_review
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_state_tf_resume := public.get_solo_attempt_state(v_tf_attempt_id);
  IF v_state_tf_resume->>'gameMode' <> 'true-false'
     OR (v_state_tf_resume->'review'->>'isCorrect')::boolean IS NOT TRUE
     OR (v_state_tf_resume->'score'->>'currentStreak')::integer <> 2 THEN
    RAISE EXCEPTION 'F5 resume failed to restore True/False review/score state';
  END IF;

  -- Complete True/False attempt & verify Teacher Results + non-owner denial
  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_comp_tf := public.complete_solo_attempt(v_student, v_tf_attempt_id);
  IF v_comp_tf->>'status' <> 'completed' OR (v_comp_tf->>'correctCount')::integer <> 2 THEN
    RAISE EXCEPTION 'complete_solo_attempt failed for True or False';
  END IF;

  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_other_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_teacher::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_err_caught := false;
  BEGIN
    PERFORM public.get_assignment_results(v_tf_assign_id);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'Non-owner teacher must not read assignment results';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_teacher::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher::text, 'role', 'authenticated')::text, true);
  v_results_tf := public.get_assignment_results(v_tf_assign_id);
  IF (v_results_tf->>'completedAttempts')::integer <> 1 THEN
    RAISE EXCEPTION 'Teacher get_assignment_results did not record completed True/False attempt';
  END IF;

  -- Quick Quiz full regression (mixed MC + TF, open -> start -> submit Q0 -> advance -> submit Q1 -> F5 -> complete)
  PERFORM set_config('request.jwt.claim.sub', v_student::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_student::text, 'role', 'authenticated')::text, true);
  v_open_qq := public.open_quiz_assignment(v_qq_assign_code);
  IF v_open_qq->>'gameMode' <> 'quick-quiz' THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on open_quiz_assignment';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_start_qq := public.start_assignment_attempt(v_student, v_qq_assign_id, 'Student 4A2B', '🚀');
  v_qq_attempt_id := (v_start_qq->>'attemptId')::uuid;
  v_qq_sq0_id := (v_start_qq->'question'->>'sessionQuestionId')::uuid;
  IF v_start_qq->>'gameMode' <> 'quick-quiz' THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on start_assignment_attempt';
  END IF;

  v_sub_qq_0 := public.submit_solo_answer(v_student, v_qq_attempt_id, v_qq_sq0_id, to_jsonb(v_qq_q0_correct));
  IF (v_sub_qq_0->>'isCorrect')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on Q0 submit';
  END IF;

  v_adv_qq_1 := public.advance_solo_question(v_student, v_qq_attempt_id, 0);
  v_qq_sq1_id := (v_adv_qq_1->'question'->>'sessionQuestionId')::uuid;
  v_sub_qq_1 := public.submit_solo_answer(v_student, v_qq_attempt_id, v_qq_sq1_id, to_jsonb(v_qq_q1_correct));
  IF (v_sub_qq_1->>'isCorrect')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on Q1 submit';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE authenticated;
  v_state_qq_resume := public.get_solo_attempt_state(v_qq_attempt_id);
  IF v_state_qq_resume->>'gameMode' <> 'quick-quiz'
     OR (v_state_qq_resume->'score'->>'correctCount')::integer <> 2 THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on F5 get_solo_attempt_state';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE service_role;
  v_comp_qq := public.complete_solo_attempt(v_student, v_qq_attempt_id);
  IF v_comp_qq->>'status' <> 'completed' OR (v_comp_qq->>'correctCount')::integer <> 2 THEN
    RAISE EXCEPTION 'Quick Quiz regression failed on complete_solo_attempt';
  END IF;

  -- Re-validation on edit: editing true-false quiz to include multiple_choice must reject new attempt
  UPDATE public.quiz_questions
     SET question_type = 'multiple_choice'::public.question_type
   WHERE quiz_id = v_tf_quiz_id
     AND order_index = 0;

  v_err_caught := false;
  BEGIN
    PERFORM public.start_assignment_attempt(v_other_student, v_tf_assign_id, 'Other Student', '🦉');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM LIKE '%unsupported_question_type%' THEN
      v_err_caught := true;
    END IF;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'start_assignment_attempt must re-validate true-false quiz edit on new attempt';
  END IF;
END;
$$;

ROLLBACK;
