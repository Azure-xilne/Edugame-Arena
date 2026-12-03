-- ============================================================================
-- Sprint 3B.2C-2 — Migration 10: Row-Level Security Policies & Column Privileges
-- Authoritative Design: docs/architecture/database/RLS_POLICY_DESIGN.md (Opsi A)
-- Scope:
--   1. Does NOT modify Migrations 01-09.
--   2. Does NOT create or alter realtime.messages policies (scheduled for
--      Migration 11 after read-only Staging schema inspection).
--   3. Creates non-exposed schema `private` with 9 SECURITY DEFINER boolean
--      RLS helpers (SET search_path = '') to prevent 42P17 recursion.
--   4. Revokes direct UPDATE and internal SELECT columns on public.profiles
--      (RPC-only updates via public.upsert_my_profile) and revokes SELECT on
--      public.room_players.auth_user_id from authenticated.
--   5. Creates 22 SELECT policies across 13 tables and enforces 0 client policies
--      on public.session_question_keys and public.room_creation_idempotency.
-- Re-runnability Note:
--   Designed for forward migration via CREATE SCHEMA IF NOT EXISTS,
--   CREATE OR REPLACE FUNCTION, explicit REVOKE/GRANT, and DROP POLICY IF EXISTS
--   + CREATE POLICY so re-execution in disposable Staging remains safe, while
--   assuming Migrations 01-09 have already been applied.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Pre-flight Verification of Baseline Security Boundary (Migrations 01-09)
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
  v_table text;
  v_rls boolean;
BEGIN
  FOREACH v_table IN ARRAY v_expected_tables LOOP
    SELECT c.relrowsecurity
      INTO v_rls
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_table
       AND c.relkind = 'r';

    IF v_rls IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Migration 10 pre-flight failed: RLS is not enabled on public.%', v_table;
    END IF;
  END LOOP;
END;
$$;

-- Reinforce default-deny RLS (without FORCE ROW LEVEL SECURITY so SECURITY DEFINER
-- RPCs and triggers remain functional).
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quiz_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_question_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_creation_idempotency ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 1. Column-Level Privilege Tightening (Preserving service_role DML intact)
-- ----------------------------------------------------------------------------

-- 1A. public.profiles: RPC-only mutations via upsert_my_profile(); hide
--     legacy_guest_teacher_id and deletion_pending_at from direct PostgREST SELECT.
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  is_anonymous,
  last_role_hint,
  display_name,
  avatar_emoji,
  created_at,
  updated_at
) ON TABLE public.profiles TO authenticated;

-- 1B. public.room_players: hide auth_user_id from authenticated PostgREST SELECT.
REVOKE ALL ON TABLE public.room_players FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  room_id,
  nickname,
  avatar_emoji,
  is_connected,
  connection_status,
  last_seen_at,
  joined_at,
  left_at
) ON TABLE public.room_players TO authenticated;

-- 1C. Reinforce zero client access on private server-only tables.
REVOKE ALL ON TABLE public.session_question_keys FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.room_creation_idempotency FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Private Non-Exposed Schema & Non-Recursive SECURITY DEFINER RLS Helpers
-- ----------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA private TO authenticated;

-- 2.1 Is caller the current host of p_room_id?
CREATE OR REPLACE FUNCTION private.rls_is_room_host(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_room_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.rooms r
        WHERE r.id = p_room_id
          AND r.host_auth_id = auth.uid()
     );
$$;

-- 2.2 Is caller an eligible (non-kicked, non-left) participant in p_room_id?
CREATE OR REPLACE FUNCTION private.rls_is_eligible_room_participant(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_room_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.room_players rp
        WHERE rp.room_id = p_room_id
          AND rp.auth_user_id = auth.uid()
          AND rp.connection_status <> 'kicked'::public.player_connection_status
          AND rp.left_at IS NULL
     );
$$;

-- 2.3 Can participant read room/lobby metadata (closed rooms allowed only when >= 1 session finished)?
CREATE OR REPLACE FUNCTION private.rls_can_participant_read_room(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.rls_is_eligible_room_participant(p_room_id)
     AND EXISTS (
       SELECT 1
         FROM public.rooms r
        WHERE r.id = p_room_id
          AND (
            r.status <> 'closed'::public.room_status
            OR EXISTS (
              SELECT 1
                FROM public.game_sessions gs
               WHERE gs.room_id = r.id
                 AND gs.phase = 'finished'::public.engine_phase
            )
          )
     );
$$;

-- 2.4 Can participant read session metadata (for active play and finished results)?
CREATE OR REPLACE FUNCTION private.rls_can_participant_read_session_results(
  p_room_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_session_id IS NOT NULL
     AND private.rls_is_eligible_room_participant(p_room_id)
     AND EXISTS (
       SELECT 1
         FROM public.game_sessions gs
         JOIN public.rooms r ON r.id = gs.room_id
        WHERE gs.id = p_session_id
          AND gs.room_id = p_room_id
          AND (
            r.status <> 'closed'::public.room_status
            OR gs.phase = 'finished'::public.engine_phase
          )
     );
$$;

-- 2.5 Strict Opsi A Gate for Participants: read player_answers / score_events / player_scores
--     ONLY in review/leaderboard/finished phases (never during question_active).
CREATE OR REPLACE FUNCTION private.rls_can_participant_read_round_results(
  p_room_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_session_id IS NOT NULL
     AND private.rls_is_eligible_room_participant(p_room_id)
     AND EXISTS (
       SELECT 1
         FROM public.game_sessions gs
         JOIN public.rooms r ON r.id = gs.room_id
        WHERE gs.id = p_session_id
          AND gs.room_id = p_room_id
          AND gs.phase IN (
            'question_review'::public.engine_phase,
            'leaderboard'::public.engine_phase,
            'finished'::public.engine_phase
          )
          AND (
            r.status <> 'closed'::public.room_status
            OR gs.phase = 'finished'::public.engine_phase
          )
     );
$$;

-- 2.6 Does p_room_player_id belong to caller's eligible row in p_room_id?
CREATE OR REPLACE FUNCTION private.rls_is_own_eligible_room_player(
  p_room_id uuid,
  p_room_player_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_room_id IS NOT NULL
     AND p_room_player_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.room_players rp
        WHERE rp.id = p_room_player_id
          AND rp.room_id = p_room_id
          AND rp.auth_user_id = auth.uid()
          AND rp.connection_status <> 'kicked'::public.player_connection_status
          AND rp.left_at IS NULL
     );
$$;

-- 2.7 Is caller the host of p_session_id (or its parent room)?
CREATE OR REPLACE FUNCTION private.rls_is_session_host(p_session_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
     AND p_session_id IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.game_sessions gs
         LEFT JOIN public.rooms r ON r.id = gs.room_id
        WHERE gs.id = p_session_id
          AND (gs.host_auth_id = auth.uid() OR r.host_auth_id = auth.uid())
     );
$$;

-- 2.8 Can participant read sanitized session_questions row (only started & <= cursor)?
CREATE OR REPLACE FUNCTION private.rls_can_player_read_session_question(
  p_session_id uuid,
  p_order_index integer,
  p_started_at timestamptz
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_started_at IS NOT NULL
     AND p_order_index IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.game_sessions gs
        WHERE gs.id = p_session_id
          AND gs.phase NOT IN ('idle'::public.engine_phase, 'lobby'::public.engine_phase)
          AND p_order_index <= gs.current_question_index
          AND private.rls_can_participant_read_session_results(gs.room_id, gs.id)
     );
$$;

-- 2.9 Strict Opsi A Gate for Host: read player_answers / score_events / player_scores
--     ONLY in review/leaderboard/finished phases (never during question_active).
CREATE OR REPLACE FUNCTION private.rls_can_host_read_round_submissions(
  p_room_id uuid,
  p_session_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_session_id IS NOT NULL
     AND private.rls_is_room_host(p_room_id)
     AND EXISTS (
       SELECT 1
         FROM public.game_sessions gs
         JOIN public.rooms r ON r.id = gs.room_id
        WHERE gs.id = p_session_id
          AND gs.room_id = p_room_id
          AND gs.phase IN (
            'question_review'::public.engine_phase,
            'leaderboard'::public.engine_phase,
            'finished'::public.engine_phase
          )
          AND (
            r.status <> 'closed'::public.room_status
            OR gs.phase = 'finished'::public.engine_phase
          )
     );
$$;

-- Least-privilege EXECUTE grants for all 9 private RLS helpers (authenticated ONLY
-- for internal PostgreSQL RLS policy evaluation; schema private is not exposed in PostgREST).
REVOKE ALL ON FUNCTION private.rls_is_room_host(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_is_eligible_room_participant(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_participant_read_room(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_participant_read_session_results(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_participant_read_round_results(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_is_own_eligible_room_player(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_is_session_host(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_player_read_session_question(uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.rls_can_host_read_round_submissions(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.rls_is_room_host(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_is_eligible_room_participant(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_participant_read_room(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_participant_read_session_results(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_participant_read_round_results(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_is_own_eligible_room_player(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_is_session_host(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_player_read_session_question(uuid, integer, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION private.rls_can_host_read_round_submissions(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. RLS Policies on Core Tables (SELECT Only for authenticated)
-- ----------------------------------------------------------------------------

-- 3.1 public.profiles (1 policy)
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = (SELECT auth.uid()));

-- 3.2 public.quizzes (1 policy)
DROP POLICY IF EXISTS quizzes_select_owner ON public.quizzes;
CREATE POLICY quizzes_select_owner
  ON public.quizzes
  FOR SELECT
  TO authenticated
  USING (
    owner_auth_id = (SELECT auth.uid())
    AND deleted_at IS NULL
  );

-- 3.3 public.quiz_questions (1 policy)
DROP POLICY IF EXISTS quiz_questions_select_owner ON public.quiz_questions;
CREATE POLICY quiz_questions_select_owner
  ON public.quiz_questions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.quizzes q
       WHERE q.id = quiz_questions.quiz_id
         AND q.owner_auth_id = (SELECT auth.uid())
         AND q.deleted_at IS NULL
    )
  );

-- 3.4 public.question_options (1 policy)
DROP POLICY IF EXISTS question_options_select_owner ON public.question_options;
CREATE POLICY question_options_select_owner
  ON public.question_options
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.quiz_questions qq
        JOIN public.quizzes q ON q.id = qq.quiz_id
       WHERE qq.id = question_options.question_id
         AND q.owner_auth_id = (SELECT auth.uid())
         AND q.deleted_at IS NULL
    )
  );

-- 3.5 public.rooms (2 policies)
DROP POLICY IF EXISTS rooms_select_host ON public.rooms;
CREATE POLICY rooms_select_host
  ON public.rooms
  FOR SELECT
  TO authenticated
  USING (host_auth_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rooms_select_participant ON public.rooms;
CREATE POLICY rooms_select_participant
  ON public.rooms
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_room(id));

-- 3.6 public.room_players (2 policies)
DROP POLICY IF EXISTS room_players_select_host ON public.room_players;
CREATE POLICY room_players_select_host
  ON public.room_players
  FOR SELECT
  TO authenticated
  USING (private.rls_is_room_host(room_id));

DROP POLICY IF EXISTS room_players_select_participant ON public.room_players;
CREATE POLICY room_players_select_participant
  ON public.room_players
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_room(room_id));

-- 3.7 public.teams (2 policies)
DROP POLICY IF EXISTS teams_select_host ON public.teams;
CREATE POLICY teams_select_host
  ON public.teams
  FOR SELECT
  TO authenticated
  USING (private.rls_is_room_host(room_id));

DROP POLICY IF EXISTS teams_select_participant ON public.teams;
CREATE POLICY teams_select_participant
  ON public.teams
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_room(room_id));

-- 3.8 public.team_members (2 policies)
DROP POLICY IF EXISTS team_members_select_host ON public.team_members;
CREATE POLICY team_members_select_host
  ON public.team_members
  FOR SELECT
  TO authenticated
  USING (private.rls_is_room_host(room_id));

DROP POLICY IF EXISTS team_members_select_participant ON public.team_members;
CREATE POLICY team_members_select_participant
  ON public.team_members
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_room(room_id));

-- 3.9 public.game_sessions (2 policies)
DROP POLICY IF EXISTS game_sessions_select_host ON public.game_sessions;
CREATE POLICY game_sessions_select_host
  ON public.game_sessions
  FOR SELECT
  TO authenticated
  USING (
    host_auth_id = (SELECT auth.uid())
    OR private.rls_is_room_host(room_id)
  );

DROP POLICY IF EXISTS game_sessions_select_participant ON public.game_sessions;
CREATE POLICY game_sessions_select_participant
  ON public.game_sessions
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_session_results(room_id, id));

-- 3.10 public.session_questions (2 policies)
DROP POLICY IF EXISTS session_questions_select_host ON public.session_questions;
CREATE POLICY session_questions_select_host
  ON public.session_questions
  FOR SELECT
  TO authenticated
  USING (private.rls_is_session_host(session_id));

DROP POLICY IF EXISTS session_questions_select_participant ON public.session_questions;
CREATE POLICY session_questions_select_participant
  ON public.session_questions
  FOR SELECT
  TO authenticated
  USING (
    private.rls_can_player_read_session_question(session_id, order_index, started_at)
  );

-- 3.11 public.session_question_keys: ZERO policies (default-deny)

-- 3.12 public.player_answers (2 policies — Strict Opsi A phase gate for host & own player)
DROP POLICY IF EXISTS player_answers_select_host_review ON public.player_answers;
CREATE POLICY player_answers_select_host_review
  ON public.player_answers
  FOR SELECT
  TO authenticated
  USING (private.rls_can_host_read_round_submissions(room_id, session_id));

DROP POLICY IF EXISTS player_answers_select_own ON public.player_answers;
CREATE POLICY player_answers_select_own
  ON public.player_answers
  FOR SELECT
  TO authenticated
  USING (
    private.rls_is_own_eligible_room_player(room_id, room_player_id)
    AND private.rls_can_participant_read_round_results(room_id, session_id)
  );

-- 3.13 public.player_scores (2 policies — Strict Opsi A phase gate for host & participant)
DROP POLICY IF EXISTS player_scores_select_host_review ON public.player_scores;
CREATE POLICY player_scores_select_host_review
  ON public.player_scores
  FOR SELECT
  TO authenticated
  USING (private.rls_can_host_read_round_submissions(room_id, session_id));

DROP POLICY IF EXISTS player_scores_select_participant ON public.player_scores;
CREATE POLICY player_scores_select_participant
  ON public.player_scores
  FOR SELECT
  TO authenticated
  USING (private.rls_can_participant_read_round_results(room_id, session_id));

-- 3.14 public.score_events (2 policies — Strict Opsi A phase gate for host & own player)
DROP POLICY IF EXISTS score_events_select_host_review ON public.score_events;
CREATE POLICY score_events_select_host_review
  ON public.score_events
  FOR SELECT
  TO authenticated
  USING (private.rls_can_host_read_round_submissions(room_id, session_id));

DROP POLICY IF EXISTS score_events_select_own ON public.score_events;
CREATE POLICY score_events_select_own
  ON public.score_events
  FOR SELECT
  TO authenticated
  USING (
    private.rls_is_own_eligible_room_player(room_id, room_player_id)
    AND private.rls_can_participant_read_round_results(room_id, session_id)
  );

-- 3.15 public.room_creation_idempotency: ZERO policies (default-deny)

COMMENT ON SCHEMA private IS
  'Sprint 3B.2C-2: Non-exposed schema (excluded from PostgREST db_schemas) hosting boolean-only SECURITY DEFINER RLS recursion-breaker helpers.';
