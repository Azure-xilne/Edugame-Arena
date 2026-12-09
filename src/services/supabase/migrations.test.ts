import { describe, expect, it } from 'vitest';

const migrationModules = import.meta.glob<string>('../../../supabase/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const verificationModules = import.meta.glob<string>(
  [
    '../../../supabase/tests/concurrent_room_and_team_harness.mjs',
    '../../../supabase/tests/concurrent_solo_assignment_harness.mjs',
    '../../../supabase/tests/assignments_and_solo_play_verification.sql',
    '../../../supabase/tests/migration12_solo_game_mode_verification.sql',
    '../../../supabase/rollbacks/20261127211012_solo_game_mode_adapter_foundation_rollback.sql',
  ],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const EXPECTED_CORE_TABLES = [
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
] as const;

const EXPECTED_INFRA_TABLES = ['room_creation_idempotency'] as const;

describe('Sprint 3B.2A SQL migration foundation (static structure checks)', () => {
  const entries = Object.entries(migrationModules)
    .map(([path, sql]) => ({
      filename: path.split('/').pop() ?? path,
      sql,
    }))
    .sort((a, b) => a.filename.localeCompare(b.filename));

  const migrationFiles = entries.map((entry) => entry.filename);
  const allSql = entries.map((entry) => entry.sql).join('\n');

  it('has ordered migration files starting with extensions & types and ending with RLS policies', () => {
    expect(migrationFiles).toEqual([
      '20261127211001_extensions_and_types.sql',
      '20261127211002_profiles_and_quizzes.sql',
      '20261127211003_rooms_and_teams.sql',
      '20261127211004_game_sessions_and_questions.sql',
      '20261127211005_answers_and_scoring.sql',
      '20261127211006_integrity_triggers_and_security_boundary.sql',
      '20261127211007_security_hardening_and_privileges.sql',
      '20261127211008_identity_and_quiz_rpcs.sql',
      '20261127211009_room_and_team_rpcs.sql',
      '20261127211010_rls_policies.sql',
      '20261127211011_assignments_and_solo_play.sql',
      '20261127211012_solo_game_mode_adapter_foundation.sql',
    ]);
  });

  it('creates all 14 core domain tables plus 1 idempotency infrastructure table with RLS enabled and zero policies in migrations 01-09, and adds 2 Solo V1 tables in migration 11', () => {
    const createdTables = Array.from(
      allSql.matchAll(/CREATE TABLE public\.([a-z_]+)\s*\(/g),
      (match) => match[1],
    );
    expect(createdTables).toEqual([
      ...EXPECTED_CORE_TABLES,
      ...EXPECTED_INFRA_TABLES,
      'quiz_assignments',
      'quiz_assignment_attempts',
    ]);

    for (const table of [
      ...EXPECTED_CORE_TABLES,
      ...EXPECTED_INFRA_TABLES,
      'quiz_assignments',
      'quiz_assignment_attempts',
    ]) {
      expect(allSql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }

    const migrations01To09Sql = entries
      .slice(0, 9)
      .map((entry) => entry.sql)
      .join('\n');
    expect(migrations01To09Sql).not.toMatch(/CREATE\s+POLICY/i);
    expect(
      entries
        .slice(0, 6)
        .map((entry) => entry.sql)
        .join('\n'),
    ).not.toMatch(/service_role/i);
  });

  it('hardens existing trigger functions with empty search_path and least-privilege revokes in migration 07', () => {
    const migration07 = entries.find(
      (entry) => entry.filename === '20261127211007_security_hardening_and_privileges.sql',
    )?.sql;
    expect(migration07).toBeDefined();
    expect(migration07).toContain("SET search_path = ''");
    expect(migration07).toContain('FROM PUBLIC, anon, authenticated, service_role;');
    expect(migration07).toContain(
      'GRANT UPDATE (display_name, avatar_emoji, last_role_hint)\n  ON TABLE public.profiles\n  TO authenticated;',
    );
    expect(migration07).toContain('FOR NO KEY UPDATE;');
  });

  it('implements all 8 hardened Sprint 3B.2B-2 functions safely in migration 08', () => {
    const migration08 = entries.find(
      (entry) => entry.filename === '20261127211008_identity_and_quiz_rpcs.sql',
    )?.sql;
    expect(migration08).toBeDefined();

    const expectedFunctions = [
      'fn_anonymize_profile_data',
      'fn_prepare_profile_deletion',
      'fn_upsert_quiz_contents',
      'upsert_my_profile',
      'anonymize_and_prepare_account_deletion',
      'save_quiz',
      'import_local_quizzes',
      'soft_delete_quiz',
    ];
    for (const fn of expectedFunctions) {
      expect(migration08).toContain(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(migration08).toContain(`REVOKE ALL ON FUNCTION public.${fn}(`);
    }

    expect(migration08).toContain('ADD COLUMN IF NOT EXISTS deletion_pending_at timestamptz');
    expect(migration08).toContain('account_deletion_pending');
    expect(migration08).toContain("EXCEPTION WHEN SQLSTATE '40P01'");
    expect(migration08).toContain("v_conflict_constraint = 'quizzes_owner_legacy_local_uidx'");
    expect(migration08).toContain(
      'SET CONSTRAINTS\n            public.quiz_questions_quiz_order_uk',
    );
    expect(migration08).not.toMatch(/pg_catalog\.COALESCE/i);
    expect(migration08).not.toMatch(/SET\s+CONSTRAINTS\s+ALL/i);
    expect(migration08).toContain('TO authenticated;');
    expect(migration08).toContain(
      'GRANT EXECUTE ON FUNCTION public.anonymize_and_prepare_account_deletion(uuid) TO service_role;',
    );
  });

  it('implements all 9 hardened Sprint 3B.2B-3 functions and idempotency table in migration 09', () => {
    const migration09 = entries.find(
      (entry) => entry.filename === '20261127211009_room_and_team_rpcs.sql',
    )?.sql;
    expect(migration09).toBeDefined();

    const expectedFunctions = [
      'fn_generate_room_code',
      'fn_assert_active_profile',
      'create_room',
      'prepare_rematch_lobby',
      'join_room_by_code',
      'kick_room_player',
      'leave_room',
      'heartbeat_room_player',
      'assign_team',
    ];
    for (const fn of expectedFunctions) {
      expect(migration09).toContain(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(migration09).toContain(`REVOKE ALL ON FUNCTION public.${fn}(`);
    }

    expect(migration09).toContain('CREATE TABLE public.room_creation_idempotency');
    expect(migration09).toContain('REFERENCES public.rooms(id) ON DELETE SET NULL');
    expect(migration09).toContain('extensions.gen_random_bytes(6)');
    expect(migration09).toContain('extensions.digest(');
    expect(migration09).toContain('v_pre_claim_now');
    expect(migration09).toContain('v_decision_now');
    expect(migration09).toContain('v_actual_claim_at');
    expect(migration09).toContain('idempotency_key_actor_mismatch');
    expect(migration09).toContain('idempotency_key_payload_mismatch');
    expect(migration09).toContain('idempotency_key_expired');
    expect(migration09).toContain('idempotency_result_unavailable');
    expect(migration09).not.toMatch(/pg_catalog\.COALESCE/i);
    expect(migration09).not.toMatch(/SET\s+CONSTRAINTS\s+ALL/i);
  });

  it('defines Migration 10 RLS policies, private helpers, column grants, and phase gates cleanly', () => {
    const migration10 =
      entries.find((e) => e.filename === '20261127211010_rls_policies.sql')?.sql ?? '';
    const migration10NoComments = migration10.replace(/--.*$/gm, '');
    expect(migration10.length).toBeGreaterThan(0);

    expect(migration10NoComments).toContain('CREATE SCHEMA IF NOT EXISTS private;');
    expect(migration10NoComments).not.toMatch(/FORCE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(migration10NoComments).not.toMatch(/CREATE\s+POLICY[\s\S]*ON\s+realtime\.messages/i);

    const expectedHelpers = [
      'private.rls_is_room_host',
      'private.rls_is_eligible_room_participant',
      'private.rls_can_participant_read_room',
      'private.rls_can_participant_read_session_results',
      'private.rls_can_participant_read_round_results',
      'private.rls_is_own_eligible_room_player',
      'private.rls_is_session_host',
      'private.rls_can_player_read_session_question',
      'private.rls_can_host_read_round_submissions',
    ];
    for (const helper of expectedHelpers) {
      expect(migration10).toContain(`CREATE OR REPLACE FUNCTION ${helper}`);
      expect(migration10).toContain(`GRANT EXECUTE ON FUNCTION ${helper}`);
    }
    expect(migration10).toContain('SECURITY DEFINER');
    expect(migration10).toContain("SET search_path = ''");

    expect(migration10).toContain(
      'REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;',
    );
    expect(migration10).toMatch(
      /GRANT SELECT \(\s*id,\s*is_anonymous,\s*last_role_hint,\s*display_name,\s*avatar_emoji,\s*created_at,\s*updated_at\s*\)\s+ON TABLE public\.profiles TO authenticated;/,
    );
    expect(migration10).toContain(
      'REVOKE ALL ON TABLE public.room_players FROM PUBLIC, anon, authenticated;',
    );
    expect(migration10).toMatch(
      /GRANT SELECT \(\s*id,\s*room_id,\s*nickname,\s*avatar_emoji,\s*is_connected,\s*connection_status,\s*last_seen_at,\s*joined_at,\s*left_at\s*\)\s+ON TABLE public\.room_players TO authenticated;/,
    );

    const createdPolicies = Array.from(
      migration10.matchAll(/CREATE POLICY ([a-z0-9_]+)\s+ON public\.([a-z_]+)/g),
      (match) => `${match[2]}.${match[1]}`,
    );
    expect(createdPolicies).toEqual([
      'profiles.profiles_select_own',
      'quizzes.quizzes_select_owner',
      'quiz_questions.quiz_questions_select_owner',
      'question_options.question_options_select_owner',
      'rooms.rooms_select_host',
      'rooms.rooms_select_participant',
      'room_players.room_players_select_host',
      'room_players.room_players_select_participant',
      'teams.teams_select_host',
      'teams.teams_select_participant',
      'team_members.team_members_select_host',
      'team_members.team_members_select_participant',
      'game_sessions.game_sessions_select_host',
      'game_sessions.game_sessions_select_participant',
      'session_questions.session_questions_select_host',
      'session_questions.session_questions_select_participant',
      'player_answers.player_answers_select_host_review',
      'player_answers.player_answers_select_own',
      'player_scores.player_scores_select_host_review',
      'player_scores.player_scores_select_participant',
      'score_events.score_events_select_host_review',
      'score_events.score_events_select_own',
    ]);
    expect(migration10).not.toMatch(/CREATE\s+POLICY[\s\S]*ON\s+public\.session_question_keys/i);
    expect(migration10).not.toMatch(
      /CREATE\s+POLICY[\s\S]*ON\s+public\.room_creation_idempotency/i,
    );
  });

  it('implements Solo V1 assignments & self-paced play schema, R4 lock order, SHA-256 advisory bigint lock, RLS, and least-privilege grants in migration 11', () => {
    const migration11 =
      entries.find((e) => e.filename === '20261127211011_assignments_and_solo_play.sql')?.sql ?? '';
    const migration11NoComments = migration11.replace(/--.*$/gm, '');
    expect(migration11.length).toBeGreaterThan(0);

    const expectedFunctions = [
      'public.fn_generate_assignment_code',
      'private.fn_solo_attempt_advisory_key',
      'private.fn_calculate_quick_quiz_score',
      'private.rls_is_assignment_teacher',
      'private.rls_can_student_read_assigned_quiz',
      'public.create_quiz_assignment',
      'public.update_assignment_status',
      'public.open_quiz_assignment',
      'public.start_assignment_attempt',
      'public.submit_solo_answer',
      'public.advance_solo_question',
      'public.complete_solo_attempt',
      'public.get_solo_attempt_state',
      'public.get_assignment_results',
    ];
    for (const fn of expectedFunctions) {
      expect(migration11).toContain(`CREATE OR REPLACE FUNCTION ${fn}(`);
      expect(migration11).toContain(`REVOKE ALL ON FUNCTION ${fn}(`);
    }

    // Mandatory R4 architecture checks
    expect(migration11).toContain('CREATE TYPE public.assignment_status AS ENUM');
    expect(migration11).toContain('REFERENCES public.quizzes(id) ON DELETE CASCADE');
    expect(migration11).toContain('REFERENCES public.room_players(id, room_id)');
    expect(migration11).toContain('quiz_assignment_attempts_one_active_uidx');
    expect(migration11).toContain('WHERE student_auth_id IS NOT NULL');
    expect(migration11).toContain('pg_catalog.pg_advisory_xact_lock(');
    expect(migration11).toContain('pg_catalog.get_byte(v_digest, 0)');
    expect(migration11).toContain('(-(9223372036854775807::bigint) - 1)');
    expect(migration11NoComments).not.toMatch(/::bit\(64\)/i);
    expect(migration11NoComments).not.toMatch(/pg_catalog\.COALESCE/i);
    expect(migration11NoComments).not.toMatch(/SET\s+CONSTRAINTS\s+ALL/i);
    expect(migration11).toContain("SET search_path = ''");
    expect(migration11).toContain('FROM public.quizzes q');

    // Sprint 3B.2I hardening assertions:
    // 1. CRITICAL-01: Transaction-safe persisted expiration / termination payload (never rolled back via RAISE EXCEPTION)
    expect(migration11).toContain("'terminated', true");
    expect(migration11).toContain("'reason', 'attempt_terminated'");
    const terminationMatches = migration11.match(/'reason', 'attempt_terminated'/g) ?? [];
    expect(terminationMatches.length).toBe(4);
    expect(migration11).not.toContain('Assignment or live session was terminated.');

    // 2. HIGH-02: start_assignment_attempt re-validates game_mode & question types before room creation
    const startAttemptMatch = migration11.match(
      /CREATE OR REPLACE FUNCTION public\.start_assignment_attempt[\s\S]*?CREATE OR REPLACE FUNCTION public\.submit_solo_answer/,
    );
    expect(startAttemptMatch).not.toBeNull();
    expect(startAttemptMatch?.[0]).toContain("v_quiz.game_mode <> 'quick-quiz'::public.game_mode");
    expect(startAttemptMatch?.[0]).toContain('unsupported_question_type');
    // MEDIUM-02: start_assignment_attempt resume payload populates review & score
    expect(startAttemptMatch?.[0]).toContain("'review', v_review");
    expect(startAttemptMatch?.[0]).toContain("'score', v_score_json");

    // 3. MEDIUM-03: advance_solo_question & complete_solo_attempt reset current_streak = 0 on timed timeout
    const streakResetMatches = migration11.match(/SET current_streak = 0/g) ?? [];
    expect(streakResetMatches.length).toBeGreaterThanOrEqual(2);

    const createdPolicies = Array.from(
      migration11.matchAll(/CREATE POLICY ([a-z0-9_]+)\s+ON public\.([a-z_]+)/g),
      (match) => `${match[2]}.${match[1]}`,
    );
    expect(createdPolicies).toEqual([
      'quiz_assignments.quiz_assignments_select_teacher',
      'quiz_assignments.quiz_assignments_select_participant',
      'quiz_assignment_attempts.quiz_assignment_attempts_select_student',
      'quiz_assignment_attempts.quiz_assignment_attempts_select_teacher',
    ]);
  });

  it('hardens Migration 12 mode validation, payload propagation, grants, and rolled-back verification SQL cleanly', () => {
    const migration12 =
      entries.find((e) => e.filename === '20261127211012_solo_game_mode_adapter_foundation.sql')
        ?.sql ?? '';
    const migration12NoComments = migration12.replace(/--.*$/gm, '');
    expect(migration12.length).toBeGreaterThan(0);

    const updatedFunctions = [
      'private.fn_sanitize_solo_public_object',
      'private.fn_validate_solo_v1_quiz_mode',
      'public.create_quiz_assignment',
      'public.open_quiz_assignment',
      'public.start_assignment_attempt',
      'public.advance_solo_question',
      'public.get_solo_attempt_state',
    ];
    for (const fn of updatedFunctions) {
      expect(migration12).toContain(`CREATE OR REPLACE FUNCTION ${fn}(`);
      expect(migration12).toContain(`REVOKE ALL ON FUNCTION ${fn}(`);
    }

    expect(migration12NoComments).toContain("SET search_path = ''");
    expect(migration12NoComments).toContain('SECURITY DEFINER');
    expect(migration12NoComments).not.toMatch(/pg_catalog\.COALESCE/i);
    expect(migration12NoComments).not.toMatch(/SET\s+CONSTRAINTS\s+ALL/i);
    expect(migration12NoComments).not.toMatch(/::bit\(64\)/i);
    expect(migration12NoComments).toContain("'true-false'::public.game_mode");
    expect(migration12NoComments).toContain(
      "qq.question_type <> 'true_false'::public.question_type",
    );
    expect(migration12NoComments).toContain("'gameMode', v_quiz.game_mode");
    expect(migration12NoComments).toContain("'gameMode', v_session.game_mode");
    expect(migration12NoComments).toContain("'modeConfig'");
    expect(migration12NoComments).toContain("'metadata'");

    expect(migration12NoComments).toContain(
      'GRANT EXECUTE ON FUNCTION public.create_quiz_assignment(uuid, uuid, text, timestamptz, timestamptz, integer, jsonb) TO service_role;',
    );
    expect(migration12NoComments).toContain(
      'GRANT EXECUTE ON FUNCTION public.start_assignment_attempt(uuid, uuid, text, text) TO service_role;',
    );
    expect(migration12NoComments).toContain(
      'GRANT EXECUTE ON FUNCTION public.advance_solo_question(uuid, uuid, integer) TO service_role;',
    );
    expect(migration12NoComments).toContain(
      'GRANT EXECUTE ON FUNCTION public.open_quiz_assignment(text) TO authenticated;',
    );
    expect(migration12NoComments).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_solo_attempt_state(uuid) TO authenticated;',
    );
    expect(migration12NoComments).not.toMatch(
      /GRANT EXECUTE ON FUNCTION private\.fn_validate_solo_v1_quiz_mode/,
    );
    expect(migration12NoComments).not.toMatch(
      /GRANT EXECUTE ON FUNCTION private\.fn_sanitize_solo_public_object/,
    );

    const migration12VerificationSql =
      Object.entries(verificationModules).find(([path]) =>
        path.endsWith('/migration12_solo_game_mode_verification.sql'),
      )?.[1] ?? '';
    expect(migration12VerificationSql.length).toBeGreaterThan(0);
    expect(migration12VerificationSql).toContain('BEGIN;');
    expect(migration12VerificationSql).toContain('ROLLBACK;');
    expect(migration12VerificationSql).toContain('Solar System True or False');
    expect(migration12VerificationSql).toContain('Quick Quiz Regression');
    expect(migration12VerificationSql).toContain('session_question_keys');
    expect(migration12VerificationSql).toContain('v_resume_tf_active');
    expect(migration12VerificationSql).toContain('v_resume_tf_review');
    expect(migration12VerificationSql).toContain('v_adv_tf_1_retry');
    expect(migration12VerificationSql).toContain('fn_sanitize_solo_public_object');
    expect(migration12VerificationSql).not.toMatch(/->'[a-zA-Z0-9_]+'\s+IS\s+(?:NOT\s+)?NULL/);

    const migration12RollbackSql =
      Object.entries(verificationModules).find(([path]) =>
        path.endsWith('/20261127211012_solo_game_mode_adapter_foundation_rollback.sql'),
      )?.[1] ?? '';
    expect(migration12RollbackSql.length).toBeGreaterThan(0);
    expect(migration12RollbackSql).toContain('BEGIN;');
    expect(migration12RollbackSql).toContain('COMMIT;');
    expect(migration12RollbackSql).toContain(
      'DROP FUNCTION IF EXISTS private.fn_validate_solo_v1_quiz_mode(public.game_mode, uuid);',
    );
    expect(migration12RollbackSql).toContain(
      'DROP FUNCTION IF EXISTS private.fn_sanitize_solo_public_object(jsonb, integer);',
    );
    expect(migration12RollbackSql).not.toMatch(
      /\b(DELETE\s+FROM|TRUNCATE|DROP\s+TABLE|ALTER\s+TABLE)\b/i,
    );
  });

  it('enforces critical composite FKs, partial unique room_code, deferrable order constraints, and score checks', () => {
    expect(allSql).toContain('rooms_active_code_uidx');
    expect(allSql).toContain("WHERE status NOT IN ('completed', 'closed')");
    expect(allSql).toContain('FOREIGN KEY (team_id, room_id)');
    expect(allSql).toContain('FOREIGN KEY (room_player_id, room_id)');
    expect(allSql).toContain('FOREIGN KEY (room_id, quiz_id)');
    expect(allSql).toContain('FOREIGN KEY (session_id, room_id)');
    expect(allSql).toContain('FOREIGN KEY (session_question_id, session_id)');
    expect(allSql).toContain(
      'FOREIGN KEY (player_answer_id, session_id, session_question_id, room_player_id)',
    );
    expect(allSql).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(allSql).toContain('CHECK (correct_count >= 0 AND correct_count <= answered_count)');
    expect(allSql).toContain('CHECK (current_streak >= 0 AND current_streak <= max_streak)');
    expect(allSql).toContain(
      'CHECK (total_points_awarded = base_points + speed_bonus + streak_bonus)',
    );
    expect(allSql).toContain('CHECK (is_correct = true OR total_points_awarded = 0)');
    expect(allSql).toContain('fn_prepare_profile_deletion');
  });

  it('keeps Solo V1 verification SQL and concurrent harness aligned with tracker API, save_quiz schema, and full Sprint 3B.2I/3B.2K coverage', () => {
    const getVerificationFile = (name: string) =>
      Object.entries(verificationModules).find(([path]) => path.endsWith(`/${name}`))?.[1] ?? '';

    const roomHarness = getVerificationFile('concurrent_room_and_team_harness.mjs');
    const soloHarness = getVerificationFile('concurrent_solo_assignment_harness.mjs');
    const soloSqlTest = getVerificationFile('assignments_and_solo_play_verification.sql');

    expect(roomHarness.length).toBeGreaterThan(0);
    expect(soloHarness.length).toBeGreaterThan(0);
    expect(soloSqlTest.length).toBeGreaterThan(0);

    // 1. Concurrency harness uses actual createBackendTracker().register() API & cleanup lifecycle
    expect(roomHarness).toContain('register(identity, label)');
    expect(soloHarness).toContain("tracker.register(identityA, 'clientA')");
    expect(soloHarness).toContain("tracker.register(identityB, 'clientB')");
    expect(soloHarness).not.toContain('registerBackend');
    expect(soloHarness).toContain('isExecutedAsMain(import.meta.url)');
    expect(soloHarness).toContain("endClientGracefully(admin, 5000, 'admin')");
    expect(soloHarness).toContain("endClientGracefully(cleanupClient, 5000, 'fixture-cleanup')");
    // Test #12 checks persisted DB status outside the if/else race branches
    const test12Match = soloHarness.match(/\/\/ 4\. Test #12[\s\S]*?\/\/ 5\. Test #13/);
    expect(test12Match).not.toBeNull();
    expect(test12Match?.[0]).toContain('FROM public.quiz_assignment_attempts WHERE id = $1');
    expect(test12Match?.[0]).toContain("assert.equal(persistedAttempt.status, 'expired'");

    // 2. SQL verification script avoids invalid UUID-to-jsonb coercion & invalid save_quiz keys
    expect(soloSqlTest).not.toContain('SELECT * INTO v_assign_tdel_active');
    expect(soloSqlTest).not.toContain('acceptedAnswers');
    expect(soloSqlTest).toContain("'correctAnswer', jsonb_build_array('Paris')");

    // 3. Timed advance_solo_question streak reset + unsupported game_mode coverage
    expect(soloSqlTest).toContain('v_assign_timed_adv');
    expect(soloSqlTest).toContain(
      'advancing past unanswered timed Q1 must reset current_streak to 0',
    );
    expect(soloSqlTest).toContain('"gameMode": "memory-match"');
    expect(soloSqlTest).toContain(
      'start_assignment_attempt must reject quiz edited to unsupported game_mode (22023)',
    );
    expect(soloSqlTest).toContain('SELECT status INTO v_persisted_status');
    expect(soloSqlTest).toContain(
      "IF (v_state_active->>'review') IS NOT NULL OR (v_state_active->>'score') IS NOT NULL THEN",
    );
    expect(soloSqlTest).not.toMatch(/->'[a-zA-Z0-9_]+'\s+IS\s+(?:NOT\s+)?NULL/);
  });
});
