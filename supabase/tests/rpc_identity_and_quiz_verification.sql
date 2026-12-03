-- ============================================================================
-- Sprint 3B.2B-2 — Identity, Account Deletion & Quiz Authoring RPC Verification
-- Usage: Run manually inside a disposable local or staging PostgreSQL 17+ DB.
--        Wrapped in BEGIN ... ROLLBACK so zero test data persists.
-- ============================================================================

BEGIN;

-- 1. Verify all 8 functions exist with SECURITY DEFINER, empty search_path (''),
--    exact EXECUTE privileges, deletion_pending_at protection, and 0 RLS policies.
DO $$
DECLARE
  v_fn_sigs text[] := ARRAY[
    'public.fn_anonymize_profile_data(uuid)',
    'public.fn_prepare_profile_deletion()',
    'public.fn_upsert_quiz_contents(uuid,uuid,jsonb,text)',
    'public.upsert_my_profile(text,text,public.user_role_hint,text)',
    'public.anonymize_and_prepare_account_deletion(uuid)',
    'public.save_quiz(jsonb)',
    'public.import_local_quizzes(jsonb)',
    'public.soft_delete_quiz(uuid)'
  ];
  v_sig text;
  v_secdef boolean;
  v_proconfig text[];
  v_policy_count integer;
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
      RAISE EXCEPTION 'Function % must set empty search_path (proconfig=%)', v_sig, v_proconfig;
    END IF;

    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon must not have EXECUTE on %', v_sig;
    END IF;
  END LOOP;

  -- Internal helpers & trigger: denied for authenticated and service_role
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_anonymize_profile_data(uuid)',
    'public.fn_prepare_profile_deletion()',
    'public.fn_upsert_quiz_contents(uuid,uuid,jsonb,text)'
  ] LOOP
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Internal/trigger function % must not grant EXECUTE to authenticated or service_role', v_sig;
    END IF;
  END LOOP;

  -- Client RPCs: authenticated ONLY (service_role must NOT hold EXECUTE)
  FOREACH v_sig IN ARRAY ARRAY[
    'public.upsert_my_profile(text,text,public.user_role_hint,text)',
    'public.save_quiz(jsonb)',
    'public.import_local_quizzes(jsonb)',
    'public.soft_delete_quiz(uuid)'
  ] LOOP
    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated missing EXECUTE on %', v_sig;
    END IF;

    IF has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role must not hold EXECUTE on client RPC %', v_sig;
    END IF;
  END LOOP;

  -- Server-only RPC: service_role ONLY (authenticated must NOT hold EXECUTE)
  IF has_function_privilege('authenticated', 'public.anonymize_and_prepare_account_deletion(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not hold EXECUTE on anonymize_and_prepare_account_deletion';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.anonymize_and_prepare_account_deletion(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role missing EXECUTE on anonymize_and_prepare_account_deletion';
  END IF;

  -- Verify profiles.deletion_pending_at exists and cannot be updated directly by authenticated
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns c
     WHERE c.table_schema = 'public'
       AND c.table_name = 'profiles'
       AND c.column_name = 'deletion_pending_at'
  ) THEN
    RAISE EXCEPTION 'Missing public.profiles.deletion_pending_at column';
  END IF;

  IF has_column_privilege('authenticated', 'public.profiles', 'deletion_pending_at', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated must not hold direct UPDATE privilege on profiles.deletion_pending_at';
  END IF;

  SELECT COUNT(*) INTO v_policy_count FROM pg_policies WHERE schemaname = 'public';
  IF v_policy_count <> 0 THEN
    RAISE EXCEPTION 'Expected 0 RLS policies in Sprint 3B.2B-2, found %', v_policy_count;
  END IF;
END;
$$;

-- 2. End-to-end functional & negative tests for all 5 RPCs and cascade trigger
DO $$
DECLARE
  v_teacher_a uuid := gen_random_uuid();
  v_teacher_b uuid := gen_random_uuid();
  v_player_id uuid := gen_random_uuid();
  v_profile_a jsonb;
  v_profile_b jsonb;

  v_quiz_all_types jsonb;
  v_quiz_id uuid;
  v_q0_id uuid;
  v_q1_id uuid;
  v_opt_0a uuid;
  v_opt_0b uuid;
  v_reordered_quiz jsonb;

  v_import_payload jsonb;
  v_import_res_1 jsonb;
  v_import_res_2 jsonb;
  v_import_mixed jsonb;
  v_imported_quiz_id uuid;
  v_soft_del_1 jsonb;
  v_soft_del_2 jsonb;

  v_room_id uuid := gen_random_uuid();
  v_rp_id uuid := gen_random_uuid();
  v_session_id uuid := gen_random_uuid();
  v_sq_id uuid := gen_random_uuid();
  v_pa_id uuid := gen_random_uuid();
  v_se_id uuid := gen_random_uuid();
  v_del_prep_1 jsonb;
  v_del_prep_2 jsonb;
  v_retry_err_test boolean := false;
BEGIN
  -- Seed auth.users rows for Teacher A (anonymous=true), Teacher B (anonymous=false), Player
  INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
  VALUES
    (v_teacher_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_teacher_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'teacherb@example.test', false),
    (v_player_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true);

  -- Simulate unauthenticated call (auth.uid() = NULL) -> must fail
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.upsert_my_profile('Anon Fail', NULL, 'guest_teacher', NULL);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected unauthenticated upsert_my_profile to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;
  RESET ROLE;

  -- Authenticate as Teacher A: upsert_my_profile
  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_profile_a := public.upsert_my_profile('Teacher Alpha', '🦊', 'guest_teacher', 'gt_teacher_a_001');
  IF (v_profile_a->>'isAnonymous')::boolean IS DISTINCT FROM true
     OR (v_profile_a->>'legacyGuestTeacherId') <> 'gt_teacher_a_001' THEN
    RAISE EXCEPTION 'Unexpected Teacher A profile: %', v_profile_a;
  END IF;

  -- Partial update keeps legacy_guest_teacher_id write-once
  v_profile_a := public.upsert_my_profile('Teacher Alpha Updated', NULL, NULL, 'gt_should_not_overwrite');
  IF (v_profile_a->>'displayName') <> 'Teacher Alpha Updated'
     OR (v_profile_a->>'legacyGuestTeacherId') <> 'gt_teacher_a_001' THEN
    RAISE EXCEPTION 'Expected write-once legacyGuestTeacherId preservation, got: %', v_profile_a;
  END IF;
  RESET ROLE;

  -- Authenticate as Teacher B: is_anonymous must mirror auth.users (false) & reject duplicate legacy ID claim
  PERFORM set_config('request.jwt.claim.sub', v_teacher_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.upsert_my_profile('Teacher Beta', '🦉', 'guest_teacher', 'gt_teacher_a_001');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected claiming another user legacy_guest_teacher_id to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '23505' THEN
    NULL;
  END;

  v_profile_b := public.upsert_my_profile('Teacher Beta', '🦉', 'guest_teacher', NULL);
  IF (v_profile_b->>'isAnonymous')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected Teacher B isAnonymous=false from auth.users, got: %', v_profile_b;
  END IF;
  RESET ROLE;

  -- Authenticate as Player so player profile exists too
  PERFORM set_config('request.jwt.claim.sub', v_player_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_id::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Player One', '🚀', 'guest_player', NULL);
  RESET ROLE;

  -- Back to Teacher A: save_quiz supporting ALL 6 question types + forged isCorrect stripped/resynced
  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_quiz_all_types := public.save_quiz($q${
    "title": "All 6 Question Types Suite",
    "description": "Tests MC, TF, Short Answer, Sequence, Matching, Ordering",
    "subject": "General Knowledge",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "individual",
    "status": "ready",
    "questions": [
      {
        "id": "q_mc",
        "type": "multiple_choice",
        "prompt": "Capital of France?",
        "correctAnswer": "opt_paris",
        "points": 1000,
        "timeLimitSeconds": 20,
        "options": [
          { "id": "opt_paris", "label": "Paris", "isCorrect": false },
          { "id": "opt_rome", "label": "Rome", "isCorrect": true }
        ]
      },
      {
        "id": "q_tf",
        "type": "true_false",
        "prompt": "Water freezes at 0C.",
        "correctAnswer": "opt_true",
        "points": 500,
        "timeLimitSeconds": 10,
        "options": [
          { "id": "opt_true", "label": "True" },
          { "id": "opt_false", "label": "False" }
        ]
      },
      {
        "id": "q_sa",
        "type": "short_answer",
        "prompt": "Chemical symbol for gold?",
        "correctAnswer": ["Au", "AU"],
        "points": 1200,
        "timeLimitSeconds": 25,
        "options": []
      },
      {
        "id": "q_seq",
        "type": "sequence",
        "prompt": "Next Fibonacci sequence items?",
        "correctAnswer": [1, 1, 2, 3, 5],
        "points": 1500,
        "timeLimitSeconds": 30,
        "options": []
      },
      {
        "id": "q_match",
        "type": "matching",
        "prompt": "Match element to symbol",
        "correctAnswer": [
          { "leftOptionId": "m_h", "rightValue": "H" },
          { "leftOptionId": "m_o", "rightValue": "O" }
        ],
        "points": 1500,
        "timeLimitSeconds": 30,
        "options": [
          { "id": "m_h", "label": "Hydrogen" },
          { "id": "m_o", "label": "Oxygen" }
        ]
      },
      {
        "id": "q_ord",
        "type": "ordering",
        "prompt": "Order planets from Sun",
        "correctAnswer": ["p_merc", "p_ven", "p_earth"],
        "points": 1500,
        "timeLimitSeconds": 30,
        "options": [
          { "id": "p_earth", "label": "Earth" },
          { "id": "p_merc", "label": "Mercury" },
          { "id": "p_ven", "label": "Venus" }
        ]
      }
    ]
  }$q$::jsonb);

  v_quiz_id := (v_quiz_all_types->>'id')::uuid;
  IF pg_catalog.jsonb_array_length(v_quiz_all_types->'questions') <> 6 THEN
    RAISE EXCEPTION 'Expected 6 saved questions';
  END IF;

  -- Confirm server overwrote forged client isCorrect on Q0
  IF (v_quiz_all_types->'questions'->0->'options'->0->>'isCorrect')::boolean IS DISTINCT FROM true
     OR (v_quiz_all_types->'questions'->0->'options'->1->>'isCorrect')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected server-authoritative isCorrect sync on Q0: %', v_quiz_all_types->'questions'->0;
  END IF;

  -- Atomic reorder test (swap Q0 <-> Q1 and swap Q0 options 0 <-> 1) without SET CONSTRAINTS
  v_q0_id := (v_quiz_all_types->'questions'->0->>'id')::uuid;
  v_q1_id := (v_quiz_all_types->'questions'->1->>'id')::uuid;
  v_opt_0a := (v_quiz_all_types->'questions'->0->'options'->0->>'id')::uuid;
  v_opt_0b := (v_quiz_all_types->'questions'->0->'options'->1->>'id')::uuid;

  v_reordered_quiz := public.save_quiz(jsonb_build_object(
    'id', v_quiz_id,
    'title', 'All 6 Question Types Suite',
    'description', 'Reordered',
    'subject', 'General Knowledge',
    'gradeLevel', 'junior_high',
    'gameMode', 'quick-quiz',
    'competitionMode', 'individual',
    'status', 'ready',
    'questions', jsonb_build_array(
      v_quiz_all_types->'questions'->1,
      jsonb_build_object(
        'id', v_q0_id,
        'type', 'multiple_choice',
        'prompt', 'Capital of France?',
        'correctAnswer', v_opt_0a::text,
        'points', 1000,
        'timeLimitSeconds', 20,
        'options', jsonb_build_array(
          jsonb_build_object('id', v_opt_0b, 'label', 'Rome'),
          jsonb_build_object('id', v_opt_0a, 'label', 'Paris')
        )
      )
    )
  ));

  IF (v_reordered_quiz->'questions'->0->>'id')::uuid <> v_q1_id
     OR (v_reordered_quiz->'questions'->1->>'id')::uuid <> v_q0_id
     OR (v_reordered_quiz->'questions'->1->'options'->1->>'isCorrect')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Atomic reorder failed: %', v_reordered_quiz;
  END IF;

  -- Negative save_quiz validations (all 6 types invalid + archived status)
  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","status":"archived","questions":[{"type":"short_answer","prompt":"Test?","correctAnswer":"ok"}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected archived status via save_quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad TF","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"true_false","prompt":"Only 1 opt?","correctAnswer":"o1","options":[{"id":"o1","label":"True"}]}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected invalid true_false option count to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad SA","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"short_answer","prompt":"Empty SA?","correctAnswer":"   "}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected empty short_answer to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad Seq","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"sequence","prompt":"Too short seq?","correctAnswer":[1]}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected 1-item sequence to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad Match","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"matching","prompt":"Unknown option?","correctAnswer":{"unknown":"X"},"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected invalid matching key to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz($bad${"title":"Bad Order","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"ordering","prompt":"Dup permutation?","correctAnswer":["a","a"],"options":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}]}$bad$::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected duplicate ordering permutation to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  RESET ROLE;

  -- Non-owner Teacher B cannot update Teacher A's quiz
  PERFORM set_config('request.jwt.claim.sub', v_teacher_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.save_quiz(jsonb_build_object(
      'id', v_quiz_id,
      'title', 'Hijack Attempt',
      'subject', 'Math',
      'gradeLevel', 'elementary',
      'gameMode', 'quick-quiz',
      'questions', jsonb_build_array(jsonb_build_object('type', 'short_answer', 'prompt', '1+1?', 'correctAnswer', '2'))
    ));
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected non-owner save_quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  RESET ROLE;

  -- Teacher A: import_local_quizzes idempotency + mixed valid/corrupt batch isolation (SET CONSTRAINTS public.*)
  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_import_payload := $imp$[
    {
      "id": "quiz_local_001",
      "teacherId": "gt_ignored_client_id",
      "title": "Imported Math Draft",
      "description": "From Sprint 2 localStorage",
      "subject": "Mathematics",
      "gradeLevel": "elementary",
      "gameMode": "quick-quiz",
      "competitionMode": "individual",
      "status": "ready",
      "questions": [
        {
          "id": "q_local_1",
          "type": "multiple_choice",
          "prompt": "5 + 5 = ?",
          "correctAnswer": "opt_10",
          "points": 1000,
          "timeLimitSeconds": 20,
          "options": [
            { "id": "opt_9", "label": "9" },
            { "id": "opt_10", "label": "10" }
          ]
        }
      ]
    }
  ]$imp$::jsonb;

  v_import_res_1 := public.import_local_quizzes(v_import_payload);
  v_import_res_2 := public.import_local_quizzes(v_import_payload);

  IF (v_import_res_1->>'importedCount')::integer <> 1
     OR (v_import_res_2->>'importedCount')::integer <> 0
     OR (v_import_res_2->>'alreadyImportedCount')::integer <> 1
     OR (v_import_res_2->'mappings'->0->>'quizId') <> (v_import_res_1->'mappings'->0->>'quizId') THEN
    RAISE EXCEPTION 'Import idempotency check failed: run1=% run2=%', v_import_res_1, v_import_res_2;
  END IF;

  v_imported_quiz_id := (v_import_res_1->'mappings'->0->>'quizId')::uuid;
  RESET ROLE;

  IF (SELECT COUNT(*) FROM public.quiz_questions WHERE quiz_id = v_imported_quiz_id) <> 1
     OR (SELECT COUNT(*) FROM public.question_options qo JOIN public.quiz_questions qq ON qq.id = qo.question_id WHERE qq.quiz_id = v_imported_quiz_id) <> 2 THEN
    RAISE EXCEPTION 'Expected zero duplicated questions/options after repeat import';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  -- Mixed batch: valid draft #1, corrupt draft #2, valid draft #3
  v_import_mixed := $mix$[
    {
      "id": "quiz_local_valid_a",
      "title": "Mixed Valid A",
      "subject": "Science",
      "gradeLevel": "elementary",
      "gameMode": "quick-quiz",
      "questions": [{ "type": "short_answer", "prompt": "H2O is?", "correctAnswer": "Water" }]
    },
    {
      "id": "quiz_local_corrupt_b",
      "title": "Mixed Corrupt B",
      "subject": "Science",
      "gradeLevel": "elementary",
      "gameMode": "quick-quiz",
      "questions": [{ "type": "multiple_choice", "prompt": "Broken MC?", "correctAnswer": "x", "options": [{"id": "x", "label": "Only One"}] }]
    },
    {
      "id": "quiz_local_valid_c",
      "title": "Mixed Valid C",
      "subject": "Science",
      "gradeLevel": "senior_high",
      "gameMode": "quick-quiz",
      "questions": [{ "type": "true_false", "prompt": "Sun is a star?", "correctAnswer": "t", "options": [{"id": "t", "label": "True"}, {"id": "f", "label": "False"}] }]
    }
  ]$mix$::jsonb;

  v_import_mixed := public.import_local_quizzes(v_import_mixed);
  IF (v_import_mixed->>'importedCount')::integer <> 2
     OR (v_import_mixed->>'failedCount')::integer <> 1
     OR (v_import_mixed->'failures'->0->>'legacyLocalId') <> 'quiz_local_corrupt_b' THEN
    RAISE EXCEPTION 'Expected mixed batch 2 imported + 1 failed (quiz_local_corrupt_b), got: %', v_import_mixed;
  END IF;

  v_imported_quiz_id := (v_import_res_1->'mappings'->0->>'quizId')::uuid;
  RESET ROLE;

  IF EXISTS (
    SELECT 1 FROM public.quizzes WHERE owner_auth_id = v_teacher_a AND legacy_local_id = 'quiz_local_corrupt_b'
  ) THEN
    RAISE EXCEPTION 'Expected corrupt draft B rollback to leave zero quiz row';
  END IF;

  -- Soft delete quiz_local_001 (referenced by a room below -> verifies FK intact & idempotency)
  INSERT INTO public.rooms (id, room_code, quiz_id, host_auth_id, game_mode, competition_mode, status, settings)
  VALUES (v_room_id, 'TST82B', v_imported_quiz_id, v_teacher_a, 'quick-quiz', 'individual', 'in_progress', '{}'::jsonb);

  INSERT INTO public.room_players (id, room_id, auth_user_id, nickname)
  VALUES (v_rp_id, v_room_id, v_player_id, 'HistoryPlayer');

  INSERT INTO public.game_sessions (id, room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, total_questions, config_snapshot)
  VALUES (v_session_id, v_room_id, v_imported_quiz_id, v_teacher_a, 'quick-quiz', 'individual', 'question_active', 1, '{}'::jsonb);

  INSERT INTO public.session_questions (id, session_id, order_index, question_type, prompt, public_options, points, time_limit_seconds, started_at, closes_at)
  VALUES (v_sq_id, v_session_id, 0, 'multiple_choice', '5 + 5 = ?', '[]'::jsonb, 1000, 20, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interval '20 seconds');

  INSERT INTO public.player_scores (session_id, room_id, room_player_id, total_score, current_streak, max_streak, correct_count, answered_count, total_response_time_ms)
  VALUES (v_session_id, v_room_id, v_rp_id, 1200, 1, 1, 1, 1, 1500);

  INSERT INTO public.player_answers (id, session_id, room_id, session_question_id, room_player_id, submitted_answer, is_correct, response_time_ms, submitted_at)
  VALUES (v_pa_id, v_session_id, v_room_id, v_sq_id, v_rp_id, '"opt"'::jsonb, true, 1500, pg_catalog.clock_timestamp());

  INSERT INTO public.score_events (id, session_id, room_id, player_answer_id, room_player_id, session_question_id, is_correct, base_points, speed_bonus, streak_bonus, total_points_awarded, response_time_ms)
  VALUES (v_se_id, v_session_id, v_room_id, v_pa_id, v_rp_id, v_sq_id, true, 1000, 200, 0, 1200, 1500);

  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_soft_del_1 := public.soft_delete_quiz(v_imported_quiz_id);
  v_soft_del_2 := public.soft_delete_quiz(v_imported_quiz_id);
  IF (v_soft_del_1->>'alreadyDeleted')::boolean IS DISTINCT FROM false
     OR (v_soft_del_2->>'alreadyDeleted')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'soft_delete_quiz idempotency failed: % / %', v_soft_del_1, v_soft_del_2;
  END IF;

  -- Cannot save_quiz on soft-deleted quiz
  BEGIN
    PERFORM public.save_quiz(jsonb_build_object(
      'id', v_imported_quiz_id,
      'title', 'Resurrect?',
      'subject', 'Mathematics',
      'gradeLevel', 'elementary',
      'gameMode', 'quick-quiz',
      'questions', jsonb_build_array(jsonb_build_object('type', 'short_answer', 'prompt', '1+1?', 'correctAnswer', '2'))
    ));
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected updating soft-deleted quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
  END;

  -- authenticated cannot invoke anonymize_and_prepare_account_deletion
  BEGIN
    PERFORM public.anonymize_and_prepare_account_deletion(v_teacher_a);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected authenticated account deletion prep RPC call to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  -- service_role invokes anonymize_and_prepare_account_deletion (simulates step before auth.admin.deleteUser)
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.save_quiz('{}'::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected service_role save_quiz call to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  v_del_prep_1 := public.anonymize_and_prepare_account_deletion(v_teacher_a);
  -- Retry on deletion_pending account must remain idempotent
  v_del_prep_2 := public.anonymize_and_prepare_account_deletion(v_teacher_a);
  RESET ROLE;

  IF (v_del_prep_1->>'status') <> 'prepared'
     OR (v_del_prep_1->>'deletionPendingAt') IS NULL
     OR (v_del_prep_2->>'deletionPendingAt') <> (v_del_prep_1->>'deletionPendingAt')
     OR (v_del_prep_2->>'closedRoomsCount')::integer <> 0 THEN
    RAISE EXCEPTION 'Unexpected account deletion prep / retry result: run1=% run2=%', v_del_prep_1, v_del_prep_2;
  END IF;

  -- Verify all 4 user RPCs reject Teacher A while deletion_pending_at IS NOT NULL
  PERFORM set_config('request.jwt.claim.sub', v_teacher_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_teacher_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    PERFORM public.upsert_my_profile('Blocked Name', NULL, NULL, NULL);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected upsert_my_profile rejection under deletion_pending' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.save_quiz('{"title":"Blocked Quiz","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"short_answer","prompt":"Blocked?","correctAnswer":"no"}]}'::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected save_quiz rejection under deletion_pending' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.import_local_quizzes('[{"id":"quiz_blocked","title":"Blocked","subject":"Math","gradeLevel":"elementary","gameMode":"quick-quiz","questions":[{"type":"short_answer","prompt":"Blocked?","correctAnswer":"no"}]}]'::jsonb);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected import_local_quizzes rejection under deletion_pending' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM public.soft_delete_quiz(v_quiz_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected soft_delete_quiz rejection under deletion_pending' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;
  RESET ROLE;

  -- Simulate Supabase Admin API deleting auth.users -> cascades to profiles -> triggers fn_prepare_profile_deletion()
  DELETE FROM auth.users WHERE id = v_teacher_a;

  -- Verify Teacher A profile is gone, unplayed quizzes purged, room-referenced quiz archived, and game history preserved
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_teacher_a) THEN
    RAISE EXCEPTION 'Expected Teacher A profile cascade deleted';
  END IF;

  IF EXISTS (SELECT 1 FROM public.quizzes WHERE id = v_quiz_id) THEN
    RAISE EXCEPTION 'Expected unreferenced quiz_all_types purged';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.quizzes WHERE id = v_imported_quiz_id AND owner_auth_id IS NULL AND status = 'archived' AND deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Expected session-referenced imported quiz preserved and anonymized';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.rooms WHERE id = v_room_id AND status = 'closed' AND host_auth_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.game_sessions WHERE id = v_session_id AND phase = 'finished' AND host_auth_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.player_answers WHERE id = v_pa_id)
     OR NOT EXISTS (SELECT 1 FROM public.score_events WHERE id = v_se_id) THEN
    RAISE EXCEPTION 'Expected historical room, session, answers, and score_events preserved';
  END IF;

  -- Also verify player cascade deletion preserves historical answers & scores while nullifying auth_user_id
  DELETE FROM auth.users WHERE id = v_player_id;
  IF NOT EXISTS (SELECT 1 FROM public.room_players WHERE id = v_rp_id AND auth_user_id IS NULL AND nickname = 'HistoryPlayer') THEN
    RAISE EXCEPTION 'Expected player nickname preserved and auth_user_id nullified on auth.users delete';
  END IF;

  -- Non-40P01 exception in anonymize_and_prepare_account_deletion propagates without retry loop
  BEGIN
    PERFORM public.anonymize_and_prepare_account_deletion(NULL);
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_retry_err_test := true;
  END;
  IF NOT v_retry_err_test THEN
    RAISE EXCEPTION 'Expected NULL p_auth_user_id to fail immediately with SQLSTATE 22023';
  END IF;
END;
$$;

ROLLBACK;
