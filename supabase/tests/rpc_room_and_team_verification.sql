-- ============================================================================
-- Sprint 3B.2B-3 — Room, Lobby, Join, Reconnect & Team RPC Verification
-- Usage: Single-session functional & negative verification script for disposable
--        local or staging PostgreSQL 17+. Wrapped in BEGIN ... ROLLBACK.
-- Note: True multi-connection concurrency MUST be verified separately using
--       supabase/tests/concurrent_room_and_team_harness.mjs (pidA !== pidB).
-- ============================================================================

BEGIN;

-- 1. Verify all 9 functions, room_creation_idempotency table, privileges,
--    search_path = '', and zero RLS policies
DO $$
DECLARE
  v_fn_sigs text[] := ARRAY[
    'public.fn_generate_room_code()',
    'public.fn_assert_active_profile(uuid)',
    'public.create_room(uuid,uuid,text,public.competition_mode,jsonb,integer,integer)',
    'public.prepare_rematch_lobby(uuid,uuid)',
    'public.join_room_by_code(uuid,text,text,text)',
    'public.kick_room_player(uuid,uuid,uuid)',
    'public.leave_room(uuid)',
    'public.heartbeat_room_player(uuid)',
    'public.assign_team(uuid,uuid,uuid)'
  ];
  v_sig text;
  v_secdef boolean;
  v_proconfig text[];
  v_rls boolean;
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

  -- Internal helpers: zero EXECUTE for authenticated & service_role
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_generate_room_code()',
    'public.fn_assert_active_profile(uuid)'
  ] LOOP
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE')
       OR has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Internal helper % must not grant EXECUTE to authenticated/service_role', v_sig;
    END IF;
  END LOOP;

  -- Server-only RPCs: service_role ONLY
  FOREACH v_sig IN ARRAY ARRAY[
    'public.create_room(uuid,uuid,text,public.competition_mode,jsonb,integer,integer)',
    'public.prepare_rematch_lobby(uuid,uuid)',
    'public.join_room_by_code(uuid,text,text,text)',
    'public.kick_room_player(uuid,uuid,uuid)'
  ] LOOP
    IF has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated must not hold EXECUTE on server-only RPC %', v_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role missing EXECUTE on %', v_sig;
    END IF;
  END LOOP;

  -- Client RPCs: authenticated ONLY
  FOREACH v_sig IN ARRAY ARRAY[
    'public.leave_room(uuid)',
    'public.heartbeat_room_player(uuid)',
    'public.assign_team(uuid,uuid,uuid)'
  ] LOOP
    IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated missing EXECUTE on %', v_sig;
    END IF;
    IF has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role must not hold EXECUTE on client RPC %', v_sig;
    END IF;
  END LOOP;

  -- Verify public.room_creation_idempotency RLS + zero client access
  SELECT c.relrowsecurity
    INTO v_rls
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'room_creation_idempotency'
     AND c.relkind = 'r';

  IF v_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS not enabled on public.room_creation_idempotency';
  END IF;

  IF has_table_privilege('anon', 'public.room_creation_idempotency', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.room_creation_idempotency', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'anon/authenticated must have zero privileges on public.room_creation_idempotency';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.room_creation_idempotency', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.room_creation_idempotency', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.room_creation_idempotency', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.room_creation_idempotency', 'DELETE') THEN
    RAISE EXCEPTION 'service_role missing expected DML privileges on public.room_creation_idempotency';
  END IF;

  SELECT COUNT(*) INTO v_policy_count FROM pg_policies WHERE schemaname = 'public';
  IF v_policy_count <> 0 THEN
    RAISE EXCEPTION 'Expected 0 RLS policies in Sprint 3B.2B-3, found %', v_policy_count;
  END IF;
END;
$$;

-- 2. Functional & negative tests for create_room, idempotency/tombstone,
--    rematch, join/reconnect/rejoin, leave, heartbeat, kick, and assign_team
DO $$
DECLARE
  v_host_a uuid := gen_random_uuid();
  v_host_b uuid := gen_random_uuid();
  v_player_1 uuid := gen_random_uuid();
  v_player_2 uuid := gen_random_uuid();
  v_player_3 uuid := gen_random_uuid();

  v_quiz_a jsonb;
  v_quiz_a_id uuid;
  v_quiz_deleted_id uuid;
  v_empty_quiz_id uuid := gen_random_uuid();

  v_room_res_1 jsonb;
  v_room_res_2 jsonb;
  v_room_a_id uuid;
  v_room_a_code text;
  v_team_purple_id uuid;
  v_team_blue_id uuid;

  v_room_indiv jsonb;
  v_room_indiv_id uuid;

  v_room_del jsonb;
  v_room_del_id uuid;

  v_room_other jsonb;
  v_room_other_id uuid;
  v_other_team_id uuid;

  v_join_p1 jsonb;
  v_p1_rp_id uuid;
  v_join_p1_reconn jsonb;
  v_join_p1_rejoin jsonb;
  v_join_p2 jsonb;
  v_p2_rp_id uuid;
  v_join_p3 jsonb;
  v_p3_rp_id uuid;

  v_rematch_1 jsonb;
  v_rematch_2 jsonb;
  v_code text;
  v_deleted_count integer;

  v_missing_profile_id uuid := gen_random_uuid();
  v_idem_created_at timestamptz;
  v_idem_expires_at timestamptz;
  v_idem_retention_until timestamptz;
  v_room_created_at timestamptz;
  v_idem_created_at_after timestamptz;
  v_idem_expires_at_after timestamptz;
  v_idem_retention_after timestamptz;
BEGIN
  -- Seed auth.users + profiles
  INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous)
  VALUES
    (v_host_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_host_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true),
    (v_player_3, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', NULL, true);

  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Host Alpha', '🎓', 'guest_teacher', NULL);
  v_quiz_a := public.save_quiz($q${
    "title": "Room Test Quiz",
    "subject": "Science",
    "gradeLevel": "junior_high",
    "gameMode": "quick-quiz",
    "competitionMode": "team_battle",
    "status": "ready",
    "questions": [
      { "type": "short_answer", "prompt": "Symbol for Oxygen?", "correctAnswer": "O" }
    ]
  }$q$::jsonb);
  v_quiz_a_id := (v_quiz_a->>'id')::uuid;
  v_quiz_deleted_id := (public.save_quiz($qd${
    "title": "To Soft Delete Quiz",
    "subject": "Math",
    "gradeLevel": "elementary",
    "gameMode": "quick-quiz",
    "questions": [{ "type": "short_answer", "prompt": "1+1?", "correctAnswer": "2" }]
  }$qd$::jsonb)->>'id')::uuid;
  PERFORM public.soft_delete_quiz(v_quiz_deleted_id);
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_host_b::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_b::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.upsert_my_profile('Host Beta', '🦉', 'guest_teacher', NULL);
  RESET ROLE;

  FOREACH v_p1_rp_id IN ARRAY ARRAY[v_player_1, v_player_2, v_player_3] LOOP
    PERFORM set_config('request.jwt.claim.sub', v_p1_rp_id::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_p1_rp_id::text, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.upsert_my_profile('Player Guest', '🚀', 'guest_player', NULL);
    RESET ROLE;
  END LOOP;

  -- Quiz with 0 questions (seeded directly) must be rejected by create_room
  INSERT INTO public.quizzes (id, owner_auth_id, title, subject, grade_level, game_mode)
  VALUES (v_empty_quiz_id, v_host_a, 'Empty Quiz', 'Math', 'elementary', 'quick-quiz');

  -- Verify fn_generate_room_code format directly (via postgres owner)
  v_code := public.fn_generate_room_code();
  IF v_code !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$' THEN
    RAISE EXCEPTION 'Generated invalid room code: %', v_code;
  END IF;

  -- Switch to service_role for server-only create_room tests
  SET LOCAL ROLE service_role;

  -- Negative: nonexistent profile rejected by fn_assert_active_profile -> P0002 profile_required
  BEGIN
    PERFORM public.create_room(v_missing_profile_id, v_quiz_a_id, 'idem_missing_prof_01', 'individual', '{}'::jsonb, 10, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected nonexistent profile to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    IF SQLERRM NOT LIKE '%profile_required%' THEN
      RAISE EXCEPTION 'Unexpected error for nonexistent profile: %', SQLERRM;
    END IF;
  END;

  -- Negative: invalid idempotency key format
  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_a_id, 'short', 'team_battle', '{}'::jsonb, 60, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected short idempotency key to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%invalid_idempotency_key%' THEN
      RAISE EXCEPTION 'Unexpected error for short idempotency key: %', SQLERRM;
    END IF;
  END;

  -- Negative: empty quiz (0 questions)
  BEGIN
    PERFORM public.create_room(v_host_a, v_empty_quiz_id, 'idem_empty_quiz_0001', 'individual', '{}'::jsonb, 60, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected 0-question quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%quiz_has_no_questions%' THEN
      RAISE EXCEPTION 'Unexpected error for 0-question quiz: %', SQLERRM;
    END IF;
  END;

  -- Negative: non-owner quiz
  BEGIN
    PERFORM public.create_room(v_host_b, v_quiz_a_id, 'idem_non_owner_0001', 'individual', '{}'::jsonb, 60, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected non-owner quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%Not authorized to host quiz%' THEN
      RAISE EXCEPTION 'Unexpected error for non-owner quiz: %', SQLERRM;
    END IF;
  END;

  -- Negative: soft-deleted quiz
  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_deleted_id, 'idem_deleted_qz_0001', 'individual', '{}'::jsonb, 60, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected soft-deleted quiz to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%quiz_deleted%' THEN
      RAISE EXCEPTION 'Unexpected error for soft-deleted quiz: %', SQLERRM;
    END IF;
  END;

  -- Valid create_room (team_battle, max_players=2 for capacity test, 2 teams)
  v_room_res_1 := public.create_room(
    v_host_a,
    v_quiz_a_id,
    'idem_room_alpha_0001',
    'team_battle',
    '{"enableSpeedBonus":true,"enableStreakBonus":false}'::jsonb,
    2,
    2
  );
  v_room_a_id := (v_room_res_1->>'roomId')::uuid;
  v_room_a_code := v_room_res_1->>'roomCode';
  v_team_purple_id := (v_room_res_1->'teams'->0->>'id')::uuid;
  v_team_blue_id := (v_room_res_1->'teams'->1->>'id')::uuid;

  IF (v_room_res_1->>'idempotentHit')::boolean IS DISTINCT FROM false
     OR pg_catalog.jsonb_array_length(v_room_res_1->'teams') <> 2 THEN
    RAISE EXCEPTION 'Unexpected create_room result: %', v_room_res_1;
  END IF;

  -- Verify initial idempotency timestamps (24h expires_at, 7d retention_until, room created_at alignment)
  RESET ROLE;
  SELECT i.created_at, i.expires_at, i.retention_until
    INTO v_idem_created_at, v_idem_expires_at, v_idem_retention_until
    FROM public.room_creation_idempotency i
   WHERE i.idempotency_key = 'idem_room_alpha_0001';

  SELECT r.created_at
    INTO v_room_created_at
    FROM public.rooms r
   WHERE r.id = v_room_a_id;

  IF v_idem_created_at IS NULL OR v_idem_expires_at IS NULL OR v_idem_retention_until IS NULL OR v_room_created_at IS NULL THEN
    RAISE EXCEPTION 'Expected idempotency and room timestamps to be stored on initial claim';
  END IF;

  IF pg_catalog.abs(extract(epoch FROM (v_idem_expires_at - (v_idem_created_at + interval '24 hours')))) > 1 THEN
    RAISE EXCEPTION 'Expected expires_at within 1s of created_at + 24h (created_at=%, expires_at=%)',
      v_idem_created_at, v_idem_expires_at;
  END IF;

  IF pg_catalog.abs(extract(epoch FROM (v_idem_retention_until - (v_idem_created_at + interval '7 days')))) > 1 THEN
    RAISE EXCEPTION 'Expected retention_until within 1s of created_at + 7d (created_at=%, retention_until=%)',
      v_idem_created_at, v_idem_retention_until;
  END IF;

  IF pg_catalog.abs(extract(epoch FROM (v_idem_created_at - v_room_created_at))) > 1 THEN
    RAISE EXCEPTION 'Expected idempotency created_at within 1s of room created_at (idem=%, room=%)',
      v_idem_created_at, v_room_created_at;
  END IF;

  -- Idempotent retry with reordered JSON keys in settings -> MUST match fingerprint, return same room, & preserve timestamps
  SET LOCAL ROLE service_role;
  v_room_res_2 := public.create_room(
    v_host_a,
    v_quiz_a_id,
    'idem_room_alpha_0001',
    'team_battle',
    '{"enableStreakBonus":false,"enableSpeedBonus":true}'::jsonb,
    2,
    2
  );
  IF (v_room_res_2->>'idempotentHit')::boolean IS DISTINCT FROM true
     OR (v_room_res_2->>'roomId')::uuid <> v_room_a_id
     OR (v_room_res_2->>'roomCode') <> v_room_a_code THEN
    RAISE EXCEPTION 'Expected idempotent replay of same room, got: %', v_room_res_2;
  END IF;

  RESET ROLE;
  SELECT i.created_at, i.expires_at, i.retention_until
    INTO v_idem_created_at_after, v_idem_expires_at_after, v_idem_retention_after
    FROM public.room_creation_idempotency i
   WHERE i.idempotency_key = 'idem_room_alpha_0001';

  IF v_idem_created_at_after IS DISTINCT FROM v_idem_created_at
     OR v_idem_expires_at_after IS DISTINCT FROM v_idem_expires_at
     OR v_idem_retention_after IS DISTINCT FROM v_idem_retention_until THEN
    RAISE EXCEPTION 'Idempotent replay must not alter original timestamps (before=%,%,% after=%,%,%)',
      v_idem_created_at, v_idem_expires_at, v_idem_retention_until,
      v_idem_created_at_after, v_idem_expires_at_after, v_idem_retention_after;
  END IF;
  SET LOCAL ROLE service_role;

  -- Negative: same key + different actor -> 42501 idempotency_key_actor_mismatch
  BEGIN
    PERFORM public.create_room(
      v_host_b,
      v_quiz_a_id,
      'idem_room_alpha_0001',
      'team_battle',
      '{"enableSpeedBonus":true,"enableStreakBonus":false}'::jsonb,
      2,
      2
    );
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected actor mismatch to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%idempotency_key_actor_mismatch%' THEN
      RAISE EXCEPTION 'Unexpected error for actor mismatch: %', SQLERRM;
    END IF;
  END;

  -- Negative: same key + same actor + different payload -> 22023 idempotency_key_payload_mismatch
  BEGIN
    PERFORM public.create_room(
      v_host_a,
      v_quiz_a_id,
      'idem_room_alpha_0001',
      'team_battle',
      '{"enableSpeedBonus":true,"enableStreakBonus":false}'::jsonb,
      10,
      2
    );
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected payload mismatch to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%idempotency_key_payload_mismatch%' THEN
      RAISE EXCEPTION 'Unexpected error for payload mismatch: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Retry after source quiz is soft-deleted must STILL succeed (never re-validates quizzes)
  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.soft_delete_quiz(v_quiz_a_id);
  RESET ROLE;

  SET LOCAL ROLE service_role;
  v_room_res_2 := public.create_room(
    v_host_a,
    v_quiz_a_id,
    'idem_room_alpha_0001',
    'team_battle',
    '{"enableSpeedBonus":true,"enableStreakBonus":false}'::jsonb,
    2,
    2
  );
  IF (v_room_res_2->>'idempotentHit')::boolean IS DISTINCT FROM true
     OR (v_room_res_2->>'roomId')::uuid <> v_room_a_id THEN
    RAISE EXCEPTION 'Expected idempotent retry after quiz soft-delete to still return room';
  END IF;

  -- Restore quiz_a active for remainder of room tests (as postgres)
  RESET ROLE;
  UPDATE public.quizzes SET deleted_at = NULL, status = 'ready' WHERE id = v_quiz_a_id;

  -- Test Tombstone & Retention rules using a disposable room
  SET LOCAL ROLE service_role;
  v_room_del := public.create_room(v_host_a, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 10, 2);
  v_room_del_id := (v_room_del->>'roomId')::uuid;
  RESET ROLE;

  -- Deleting room sets room_id = NULL without deleting idempotency row -> retry must fail idempotency_result_unavailable
  DELETE FROM public.rooms WHERE id = v_room_del_id;

  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 10, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected deleted room replay to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%idempotency_result_unavailable%' THEN
      RAISE EXCEPTION 'Unexpected error for deleted room replay: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Expire expires_at while retention_until is still in the future -> tombstone active
  UPDATE public.room_creation_idempotency
     SET created_at = clk.ref_now - interval '25 hours',
         expires_at = clk.ref_now - interval '1 hour',
         retention_until = clk.ref_now + interval '143 hours'
    FROM (SELECT pg_catalog.clock_timestamp() AS ref_now) AS clk
   WHERE idempotency_key = 'idem_room_tomb_0001';

  -- Cleanup before retention_until must NOT remove the tombstone
  DELETE FROM public.room_creation_idempotency
   WHERE retention_until < pg_catalog.clock_timestamp()
     AND idempotency_key = 'idem_room_tomb_0001';
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  IF v_deleted_count <> 0 THEN
    RAISE EXCEPTION 'Cleanup before retention_until must not delete tombstone';
  END IF;

  SET LOCAL ROLE service_role;
  -- Tombstone still enforces actor mismatch & payload mismatch BEFORE expired check
  BEGIN
    PERFORM public.create_room(v_host_b, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 10, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected actor mismatch on tombstone to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%idempotency_key_actor_mismatch%' THEN
      RAISE EXCEPTION 'Unexpected error for tombstone actor mismatch: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 20, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected payload mismatch on tombstone to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%idempotency_key_payload_mismatch%' THEN
      RAISE EXCEPTION 'Unexpected error for tombstone payload mismatch: %', SQLERRM;
    END IF;
  END;

  -- Matching actor + payload on expired tombstone -> P0001 idempotency_key_expired
  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 10, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected expired tombstone to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%idempotency_key_expired%' THEN
      RAISE EXCEPTION 'Unexpected error on expired tombstone: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Advance past retention_until -> cleanup deletes tombstone, after which DB accepts key as new claim
  UPDATE public.room_creation_idempotency
     SET created_at = clk.ref_now - interval '7 days 1 minute',
         expires_at = clk.ref_now - interval '6 days 1 minute',
         retention_until = clk.ref_now - interval '1 minute'
    FROM (SELECT pg_catalog.clock_timestamp() AS ref_now) AS clk
   WHERE idempotency_key = 'idem_room_tomb_0001';

  DELETE FROM public.room_creation_idempotency
   WHERE retention_until < pg_catalog.clock_timestamp()
     AND idempotency_key = 'idem_room_tomb_0001';
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  IF v_deleted_count <> 1 THEN
    RAISE EXCEPTION 'Expected cleanup after retention_until to remove expired tombstone';
  END IF;

  SET LOCAL ROLE service_role;
  v_room_del := public.create_room(v_host_a, v_quiz_a_id, 'idem_room_tomb_0001', 'individual', '{}'::jsonb, 10, 2);
  IF (v_room_del->>'idempotentHit')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Expected key reuse after post-retention purge to behave as fresh claim';
  END IF;

  -- Create another room for cross-room team test & individual mode test
  v_room_other := public.create_room(v_host_a, v_quiz_a_id, 'idem_room_other_0001', 'team_battle', '{}'::jsonb, 10, 2);
  v_room_other_id := (v_room_other->>'roomId')::uuid;
  v_other_team_id := (v_room_other->'teams'->0->>'id')::uuid;

  v_room_indiv := public.create_room(v_host_a, v_quiz_a_id, 'idem_room_indiv_0001', 'individual', '{}'::jsonb, 10, 2);
  v_room_indiv_id := (v_room_indiv->>'roomId')::uuid;

  -- Join Player 1 & Player 2 into Room A (max_players=2)
  v_join_p1 := public.join_room_by_code(v_player_1, lower(v_room_a_code), 'Nova Star', '🦊');
  v_p1_rp_id := (v_join_p1->>'roomPlayerId')::uuid;
  IF (v_join_p1->>'joinKind') <> 'fresh' THEN
    RAISE EXCEPTION 'Expected fresh join for P1: %', v_join_p1;
  END IF;

  -- Negative: duplicate active nickname case-insensitive
  BEGIN
    PERFORM public.join_room_by_code(v_player_2, v_room_a_code, 'nova star', '🐻');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected duplicate active nickname to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '23505' THEN
    IF SQLERRM NOT LIKE '%nickname_taken%' THEN
      RAISE EXCEPTION 'Unexpected error for duplicate nickname: %', SQLERRM;
    END IF;
  END;

  v_join_p2 := public.join_room_by_code(v_player_2, v_room_a_code, 'Orion', '🦉');
  v_p2_rp_id := (v_join_p2->>'roomPlayerId')::uuid;

  -- Negative: room_full (max_players=2 already reached)
  BEGIN
    PERFORM public.join_room_by_code(v_player_3, v_room_a_code, 'Vega', '🐯');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected room_full rejection for P3' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%room_full%' THEN
      RAISE EXCEPTION 'Unexpected error on full room: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Team assignment tests on Room A
  -- 1) Non-host self-assign (NULL target -> self)
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.assign_team(v_room_a_id, v_team_purple_id, NULL);

  -- Negative: non-host trying to assign another player
  BEGIN
    PERFORM public.assign_team(v_room_a_id, v_team_blue_id, v_p2_rp_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected non-host assigning another player to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%cannot_assign_other_player%' THEN
      RAISE EXCEPTION 'Unexpected error for non-host assigning other player: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- 2) Host assign validation
  PERFORM set_config('request.jwt.claim.sub', v_host_a::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_host_a::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  -- Negative: host passing NULL p_target_player_id
  BEGIN
    PERFORM public.assign_team(v_room_a_id, v_team_blue_id, NULL);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected host NULL target to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%target_player_required%' THEN
      RAISE EXCEPTION 'Unexpected error for host NULL target: %', SQLERRM;
    END IF;
  END;

  -- Negative: cross-room team_id
  BEGIN
    PERFORM public.assign_team(v_room_a_id, v_other_team_id, v_p2_rp_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected cross-room team to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN
    IF SQLERRM NOT LIKE '%team_not_in_room%' THEN
      RAISE EXCEPTION 'Unexpected error for cross-room team: %', SQLERRM;
    END IF;
  END;

  -- Negative: individual mode room
  BEGIN
    PERFORM public.assign_team(v_room_indiv_id, v_team_purple_id, v_p1_rp_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected assign_team in individual mode to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    IF SQLERRM NOT LIKE '%invalid_competition_mode%' THEN
      RAISE EXCEPTION 'Unexpected error for individual mode assign_team: %', SQLERRM;
    END IF;
  END;

  -- Valid host move P1 -> Blue, P2 -> Purple
  PERFORM public.assign_team(v_room_a_id, v_team_blue_id, v_p1_rp_id);
  PERFORM public.assign_team(v_room_a_id, v_team_purple_id, v_p2_rp_id);
  RESET ROLE;

  IF (SELECT COUNT(*) FROM public.team_members WHERE room_id = v_room_a_id AND room_player_id = v_p1_rp_id) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 team_members row per player after team switch';
  END IF;

  -- Player 1 leave_room in 'waiting' -> clears team_members & frees seat + nickname
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.leave_room(v_room_a_id);

  -- Heartbeat after leave must fail
  BEGIN
    PERFORM public.heartbeat_room_player(v_room_a_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected heartbeat after leave to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%player_left_room%' THEN
      RAISE EXCEPTION 'Unexpected error for heartbeat after leave: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  IF EXISTS (SELECT 1 FROM public.team_members WHERE room_id = v_room_a_id AND room_player_id = v_p1_rp_id) THEN
    RAISE EXCEPTION 'Expected team_members cleaned when leaving in waiting lobby';
  END IF;

  -- Player 3 can now join freed slot, then leaves so P1 can test rejoin (same room_player_id, left_at=NULL!)
  SET LOCAL ROLE service_role;
  v_join_p3 := public.join_room_by_code(v_player_3, v_room_a_code, 'Nova Star', '🐯');
  v_p3_rp_id := (v_join_p3->>'roomPlayerId')::uuid;
  RESET ROLE;

  -- P3 leaves, P1 rejoins via UPDATE on existing row (same room_player_id!)
  PERFORM set_config('request.jwt.claim.sub', v_player_3::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_3::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.leave_room(v_room_a_id);
  RESET ROLE;

  SET LOCAL ROLE service_role;
  v_join_p1_rejoin := public.join_room_by_code(v_player_1, v_room_a_code, 'Nova Reborn', '🦊');
  IF (v_join_p1_rejoin->>'roomPlayerId')::uuid <> v_p1_rp_id
     OR (v_join_p1_rejoin->>'joinKind') <> 'rejoin'
     OR (v_join_p1_rejoin->>'teamId') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected P1 rejoin to keep same roomPlayerId and clear old team: %', v_join_p1_rejoin;
  END IF;
  RESET ROLE;

  IF NOT EXISTS (
    SELECT 1 FROM public.room_players WHERE id = v_p1_rp_id AND left_at IS NULL AND nickname = 'Nova Reborn'
  ) THEN
    RAISE EXCEPTION 'Expected P1 room_players row reactivated with left_at=NULL';
  END IF;

  -- Simulate locked room / in-progress reconnect for active P1 & test kick
  UPDATE public.rooms SET is_locked = true, status = 'in_progress' WHERE id = v_room_a_id;
  SET LOCAL ROLE service_role;
  v_join_p1_reconn := public.join_room_by_code(v_player_1, v_room_a_code, 'IgnoredNameMidGame', '🦊');
  IF (v_join_p1_reconn->>'joinKind') <> 'reconnect'
     OR (v_join_p1_reconn->>'nickname') <> 'Nova Reborn' THEN
    RAISE EXCEPTION 'Expected active reconnect while locked/in_progress keeping nickname: %', v_join_p1_reconn;
  END IF;

  -- Kick P2 mid-game -> keeps team_members for historical score integrity, blocks rejoin & leave_room
  BEGIN
    PERFORM public.kick_room_player(v_host_b, v_room_a_id, v_p2_rp_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected non-host kick to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%not_room_host%' THEN
      RAISE EXCEPTION 'Unexpected error for non-host kick: %', SQLERRM;
    END IF;
  END;

  PERFORM public.kick_room_player(v_host_a, v_room_a_id, v_p2_rp_id);

  BEGIN
    PERFORM public.join_room_by_code(v_player_2, v_room_a_code, 'Orion', '🦉');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected kicked player rejoin to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%player_kicked%' THEN
      RAISE EXCEPTION 'Unexpected error for kicked player rejoin: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_player_2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_2::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.leave_room(v_room_a_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected leave_room by kicked player not to clear kicked status' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%player_kicked%' THEN
      RAISE EXCEPTION 'Unexpected error for kicked player leave_room: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Heartbeat by active P1 succeeds
  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.heartbeat_room_player(v_room_a_id);
  RESET ROLE;

  -- Rematch tests (prepare_rematch_lobby):
  -- 1) Reject on initial 'waiting' room with 0 sessions
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.prepare_rematch_lobby(v_host_a, v_room_indiv_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected rematch on unplayed waiting room to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM NOT LIKE '%room_not_completed%' THEN
      RAISE EXCEPTION 'Unexpected error for rematch on unplayed waiting room: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- 2) Insert finished session & mark Room A completed -> prepare_rematch_lobby allocates 1 new code; retry keeps it
  INSERT INTO public.game_sessions (room_id, quiz_id, host_auth_id, game_mode, competition_mode, phase, total_questions, config_snapshot)
  VALUES (v_room_a_id, v_quiz_a_id, v_host_a, 'quick-quiz', 'team_battle', 'finished', 1, '{}'::jsonb);
  UPDATE public.rooms SET status = 'completed' WHERE id = v_room_a_id;

  SET LOCAL ROLE service_role;
  v_rematch_1 := public.prepare_rematch_lobby(v_host_a, v_room_a_id);
  v_rematch_2 := public.prepare_rematch_lobby(v_host_a, v_room_a_id);
  RESET ROLE;

  IF (v_rematch_1->>'codeRegenerated')::boolean IS DISTINCT FROM true
     OR (v_rematch_1->>'previousRoomCode') <> v_room_a_code
     OR (v_rematch_1->>'roomCode') = v_room_a_code
     OR (v_rematch_2->>'codeRegenerated')::boolean IS DISTINCT FROM false
     OR (v_rematch_2->>'alreadyPrepared')::boolean IS DISTINCT FROM true
     OR (v_rematch_2->>'roomCode') <> (v_rematch_1->>'roomCode') THEN
    RAISE EXCEPTION 'Rematch single-allocation check failed: run1=% run2=%', v_rematch_1, v_rematch_2;
  END IF;

  -- Verify deletion_pending_at blocks all 7 Sprint 3B.2B-3 RPCs using valid quizzes, rooms, players, and teams
  -- (marked directly on profiles so rooms/players/quizzes stay intact and pending-account guard is the sole rejection reason)
  UPDATE public.profiles
     SET deletion_pending_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   WHERE id IN (v_host_a, v_player_1);

  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.create_room(v_host_a, v_quiz_a_id, 'idem_pending_fail_01', 'individual', '{}'::jsonb, 10, 2);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account create_room to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on create_room, got: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.prepare_rematch_lobby(v_host_a, v_room_a_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account prepare_rematch_lobby to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on prepare_rematch_lobby, got: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.join_room_by_code(v_player_1, v_rematch_1->>'roomCode', 'Pending', '🚀');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account join to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on join_room_by_code, got: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.kick_room_player(v_host_a, v_room_a_id, v_p1_rp_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account kick_room_player to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on kick_room_player, got: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_player_1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_player_1::text, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.leave_room(v_room_a_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account leave_room to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on leave_room, got: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.heartbeat_room_player(v_room_a_id);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account heartbeat to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on heartbeat_room_player, got: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.assign_team(v_room_a_id, v_team_purple_id, NULL);
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected pending account assign_team to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending on assign_team, got: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;

  -- Also verify anonymize_and_prepare_account_deletion keeps the pending-account block active
  SET LOCAL ROLE service_role;
  PERFORM public.anonymize_and_prepare_account_deletion(v_player_1);
  BEGIN
    PERFORM public.join_room_by_code(v_player_1, v_rematch_1->>'roomCode', 'Pending', '🚀');
    RAISE EXCEPTION 'TEST_ASSERTION_FAILED: Expected anonymized pending account join to fail' USING ERRCODE = 'P9999';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    IF SQLERRM NOT LIKE '%account_deletion_pending%' THEN
      RAISE EXCEPTION 'Expected account_deletion_pending after anonymize_and_prepare_account_deletion, got: %', SQLERRM;
    END IF;
  END;
  RESET ROLE;
END;
$$;

ROLLBACK;
