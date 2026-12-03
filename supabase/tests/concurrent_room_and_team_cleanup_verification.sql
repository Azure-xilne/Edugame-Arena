-- ============================================================================
-- Sprint 3B.2B-3 — READ-ONLY Staging Fixture Cleanup Verification
-- Target: EduGame Arena Staging (PostgreSQL 17+ via Supabase SQL Editor)
--
-- Purpose:
--   Safely inspect whether any test fixtures seeded by
--   `supabase/tests/concurrent_room_and_team_harness.mjs` remain in Staging
--   without touching, altering, or deleting any data.
--
-- Exact Fixture Patterns Identified in `concurrent_room_and_team_harness.mjs`:
--   1. `runId` (L22):
--      `crypto.randomUUID().slice(0, 8)` -> `^[0-9a-f]{8}$`
--   2. `public.profiles.display_name` (L621-623):
--      `Conc_${runId}_${uid.slice(0, 4)}` -> `^Conc_[0-9a-f]{8}_[0-9a-f]{4}$`
--   3. `public.quizzes.title` (L705, L1160, L1161, L1315):
--      `Concurrent Test Quiz ${runId}`
--      `Concurrent DelA Quiz ${runId}`
--      `Concurrent DelB Quiz ${runId}`
--      `Concurrent HardDelA Quiz ${runId}`
--      -> `^Concurrent (Test|DelA|DelB|HardDelA) Quiz [0-9a-f]{8}$`
--   4. `public.room_creation_idempotency.idempotency_key` (L710, L739, L776,
--      L820, L937, L1078, L1164, L1192, L1193, L1235, L1318):
--      Exact 11 prefixes + `_${runId}`:
--      `conc_idem_same_`, `conc_idem_diff_`, `conc_idem_rb_`, `conc_idem_exp_`,
--      `conc_nick_room_`, `conc_team_race_`, `conc_del_cra_`, `conc_del_crb1_`,
--      `conc_del_crb2_`, `conc_jdel_rm_`, `conc_hdel_cr_`
--      -> `^conc_(idem_(same|diff|rb|exp)|nick_room|team_race|del_(cra|crb1|crb2)|jdel_rm|hdel_cr)_[0-9a-f]{8}$`
--   5. `public.rooms` / `game_sessions` / `room_players` / `teams` / `team_members`:
--      Linked strictly via FK (`quiz_id`, `room_id`, `host_auth_id`, `auth_user_id`)
--      to the exact matched quizzes, idempotency keys, and profiles above.
--      Note: Scenario 14B sets `rooms.host_auth_id = NULL` and
--      `quizzes.owner_auth_id = NULL`, but `rooms.quiz_id` (`ON DELETE RESTRICT`)
--      still links directly to `Concurrent DelB Quiz <runId>`.
--
-- Known Identification Limitation (Scenario 16 — `userHardDelA` & `userHardDelB`):
--   In Scenario 16 (L1311-1371), `DELETE FROM public.profiles` deletes those 2
--   profiles during the test itself (trigger `fn_prepare_profile_deletion` also
--   hard-deletes `quizHardDelA` and sets `room_players.auth_user_id = NULL`),
--   while their `auth.users` rows still wait for final `deleteSeededFixturesWithConfig()`
--   cleanup (`DELETE FROM auth.users WHERE id = ANY($1)`).
--   Because `seedIsolatedUser()` stores no `runId` marker inside `auth.users`,
--   if `deleteSeededFixturesWithConfig()` failed to remove those 2 rows, they
--   cannot be distinguished by `runId` from any other orphaned anonymous `auth.users`
--   row lacking a `profiles` row. Therefore:
--   - Row 11 reports `auth.users` deterministically matched via `profiles` / `idempotency`.
--   - Row 12 reports orphaned `auth.users` (`is_anonymous = true AND email IS NULL`
--     without a `profiles` row) strictly as a MANUAL REVIEW signal; a non-zero
--     value in Row 12 does NOT automatically prove it came from the harness and
--     must NEVER be blindly deleted without UUID/timestamp verification.
--   - Conversely, if Row 12 is `0`, then zero orphaned Scenario 16 `auth.users`
--     fixtures remain either.
-- ============================================================================

WITH
  matched_profiles AS (
    SELECT p.id
      FROM public.profiles p
     WHERE p.display_name ~ '^Conc_[0-9a-f]{8}_[0-9a-f]{4}$'
  ),
  matched_quizzes AS (
    SELECT q.id
      FROM public.quizzes q
     WHERE q.title ~ '^Concurrent (Test|DelA|DelB|HardDelA) Quiz [0-9a-f]{8}$'
        OR q.owner_auth_id IN (SELECT id FROM matched_profiles)
  ),
  matched_quiz_questions AS (
    SELECT qq.id
      FROM public.quiz_questions qq
     WHERE qq.quiz_id IN (SELECT id FROM matched_quizzes)
  ),
  matched_question_options AS (
    SELECT qo.id
      FROM public.question_options qo
     WHERE qo.question_id IN (SELECT id FROM matched_quiz_questions)
  ),
  matched_idempotency_keys AS (
    SELECT i.idempotency_key, i.room_id, i.actor_auth_id
      FROM public.room_creation_idempotency i
     WHERE i.idempotency_key ~ '^conc_(idem_(same|diff|rb|exp)|nick_room|team_race|del_(cra|crb1|crb2)|jdel_rm|hdel_cr)_[0-9a-f]{8}$'
        OR i.actor_auth_id IN (SELECT id FROM matched_profiles)
  ),
  matched_rooms AS (
    SELECT r.id
      FROM public.rooms r
     WHERE r.quiz_id IN (SELECT id FROM matched_quizzes)
        OR r.host_auth_id IN (SELECT id FROM matched_profiles)
        OR r.id IN (SELECT room_id FROM matched_idempotency_keys WHERE room_id IS NOT NULL)
  ),
  matched_idempotency AS (
    SELECT i.idempotency_key, i.room_id, i.actor_auth_id
      FROM public.room_creation_idempotency i
     WHERE i.idempotency_key IN (SELECT idempotency_key FROM matched_idempotency_keys)
        OR i.room_id IN (SELECT id FROM matched_rooms)
  ),
  matched_game_sessions AS (
    SELECT gs.id
      FROM public.game_sessions gs
     WHERE gs.room_id IN (SELECT id FROM matched_rooms)
        OR gs.quiz_id IN (SELECT id FROM matched_quizzes)
        OR gs.host_auth_id IN (SELECT id FROM matched_profiles)
  ),
  matched_room_players AS (
    SELECT rp.id
      FROM public.room_players rp
     WHERE rp.room_id IN (SELECT id FROM matched_rooms)
        OR rp.auth_user_id IN (SELECT id FROM matched_profiles)
  ),
  matched_teams AS (
    SELECT t.id
      FROM public.teams t
     WHERE t.room_id IN (SELECT id FROM matched_rooms)
  ),
  matched_team_members AS (
    SELECT tm.id
      FROM public.team_members tm
     WHERE tm.room_id IN (SELECT id FROM matched_rooms)
        OR tm.room_player_id IN (SELECT id FROM matched_room_players)
        OR tm.team_id IN (SELECT id FROM matched_teams)
  ),
  matched_identifiable_auth_users AS (
    SELECT u.id
      FROM auth.users u
     WHERE u.id IN (SELECT id FROM matched_profiles)
        OR u.id IN (SELECT actor_auth_id FROM matched_idempotency WHERE actor_auth_id IS NOT NULL)
  ),
  orphaned_anon_auth_users AS (
    SELECT u.id
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
     WHERE p.id IS NULL
       AND u.is_anonymous = true
       AND u.email IS NULL
  )
SELECT 1 AS sort_order,
       'public.room_creation_idempotency' AS target_table,
       (SELECT pg_catalog.count(*)::bigint FROM matched_idempotency) AS remaining_count,
       'Exact 11 harness key prefixes + 8-hex runId, matched profile actor, or matched room_id' AS identification_scope,
       'EXACT_HARNESS_MATCH' AS confidence
UNION ALL
SELECT 2,
       'public.rooms',
       (SELECT pg_catalog.count(*)::bigint FROM matched_rooms),
       'Matched harness quiz_id (incl. anonymized Scenario 14B room), host_auth_id, or idempotency.room_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 3,
       'public.game_sessions',
       (SELECT pg_catalog.count(*)::bigint FROM matched_game_sessions),
       'Matched harness room_id, quiz_id, or host_auth_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 4,
       'public.room_players',
       (SELECT pg_catalog.count(*)::bigint FROM matched_room_players),
       'Matched harness room_id or auth_user_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 5,
       'public.teams',
       (SELECT pg_catalog.count(*)::bigint FROM matched_teams),
       'Matched harness room_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 6,
       'public.team_members',
       (SELECT pg_catalog.count(*)::bigint FROM matched_team_members),
       'Matched harness room_id, room_player_id, or team_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 7,
       'public.quizzes',
       (SELECT pg_catalog.count(*)::bigint FROM matched_quizzes),
       'Exact title regex ^Concurrent (Test|DelA|DelB|HardDelA) Quiz [0-9a-f]{8}$ or matched profile owner',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 8,
       'public.quiz_questions',
       (SELECT pg_catalog.count(*)::bigint FROM matched_quiz_questions),
       'Matched harness quiz_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 9,
       'public.question_options',
       (SELECT pg_catalog.count(*)::bigint FROM matched_question_options),
       'Matched harness question_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 10,
       'public.profiles',
       (SELECT pg_catalog.count(*)::bigint FROM matched_profiles),
       'Exact display_name regex ^Conc_[0-9a-f]{8}_[0-9a-f]{4}$',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 11,
       'auth.users (profile/idem linked)',
       (SELECT pg_catalog.count(*)::bigint FROM matched_identifiable_auth_users),
       'Linked to matched Conc_<runId>_<uid4> profile or matched idempotency actor_auth_id',
       'EXACT_HARNESS_MATCH'
UNION ALL
SELECT 12,
       'auth.users (orphaned anon without profile)',
       (SELECT pg_catalog.count(*)::bigint FROM orphaned_anon_auth_users),
       'is_anonymous=true, email IS NULL, no profiles row (checks Scenario 16 userHardDelA/B limitation)',
       'INDIRECT_MANUAL_REVIEW_ONLY'
ORDER BY sort_order;
