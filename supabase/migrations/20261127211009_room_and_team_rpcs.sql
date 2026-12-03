-- ============================================================================
-- Sprint 3B.2B-3: Room, Lobby, Join, Reconnect & Team RPCs
-- Notes:
--   1. Does NOT modify previously applied migrations 01-08 or the 14 core tables.
--   2. Adds 1 infrastructure table: public.room_creation_idempotency
--      (request_fingerprint SHA-256, 24h expires_at, 7d retention_until,
--       room_id ON DELETE SET NULL, actor_auth_id ON DELETE CASCADE).
--   3. Declares exactly 9 SECURITY DEFINER functions with SET search_path = ''
--      and explicit schema qualification (public.*, extensions.*, auth.*, pg_catalog.*).
--   4. Enforces Global Lock Order:
--      profiles -> quizzes -> rooms -> game_sessions -> session_questions ->
--      room_players -> teams -> team_members.
--   5. Zero RLS policies are created here (scheduled for Sprint 3B.2C).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Infrastructure table: create_room idempotency & 7-day tombstone retention
-- ----------------------------------------------------------------------------

CREATE TABLE public.room_creation_idempotency (
  idempotency_key text PRIMARY KEY,
  actor_auth_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_fingerprint text NOT NULL,
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  retention_until timestamptz NOT NULL,

  CONSTRAINT room_creation_idempotency_key_format_chk
    CHECK (idempotency_key ~ '^[a-zA-Z0-9:_-]{16,128}$'),
  CONSTRAINT room_creation_idempotency_fingerprint_chk
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT room_creation_idempotency_expires_after_create_chk
    CHECK (expires_at > created_at),
  CONSTRAINT room_creation_idempotency_retention_after_expires_chk
    CHECK (retention_until >= expires_at)
);

CREATE INDEX room_creation_idempotency_retention_idx
  ON public.room_creation_idempotency (retention_until);

CREATE INDEX room_creation_idempotency_actor_idx
  ON public.room_creation_idempotency (actor_auth_id);

CREATE INDEX room_creation_idempotency_room_id_idx
  ON public.room_creation_idempotency (room_id)
  WHERE room_id IS NOT NULL;

ALTER TABLE public.room_creation_idempotency ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.room_creation_idempotency
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.room_creation_idempotency
  TO service_role;

COMMENT ON TABLE public.room_creation_idempotency IS
  'Sprint 3B.2B-3 infrastructure table: 24h retry TTL (expires_at) + 7d tombstone retention (retention_until). Zero client access; cleanup deletes only where retention_until < clock_timestamp().';

-- ----------------------------------------------------------------------------
-- 1. Internal helper: generate 6-char room code via extensions.gen_random_bytes
--    32-character unambiguous alphabet -> 256 % 32 = 0 (no modulo bias).
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_generate_room_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alphabet CONSTANT text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(6);
  v_code text := '';
  v_i integer;
  v_idx integer;
BEGIN
  FOR v_i IN 0..5 LOOP
    v_idx := (pg_catalog.get_byte(v_bytes, v_i) % 32) + 1;
    v_code := v_code || pg_catalog.substr(v_alphabet, v_idx, 1);
  END LOOP;
  RETURN v_code;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Internal helper: verify active profile & block pending-deletion accounts
--    Acquires 1. profiles FOR KEY SHARE as first step in Global Lock Order.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_assert_active_profile(p_auth_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending_at timestamptz;
BEGIN
  IF p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.deletion_pending_at
    INTO v_pending_at
    FROM public.profiles p
   WHERE p.id = p_auth_user_id
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile is required (profile_required).' USING ERRCODE = 'P0002';
  END IF;

  IF v_pending_at IS NOT NULL THEN
    RAISE EXCEPTION 'Account deletion is pending (account_deletion_pending).' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Server-only RPC: create_room
--    Uses SHA-256 fingerprint, 24h retry TTL, 7d tombstone retention,
--    post-lock-wait v_decision_now (lost claim) & v_actual_claim_at (won claim),
--    and 10x collision retry on rooms_active_code_uidx.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_room(
  p_actor_auth_id uuid,
  p_quiz_id uuid,
  p_idempotency_key text,
  p_competition_mode public.competition_mode DEFAULT NULL,
  p_settings jsonb DEFAULT '{}'::jsonb,
  p_max_players integer DEFAULT 60,
  p_team_count integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_idem_key text;
  v_settings jsonb;
  v_canonical_payload jsonb;
  v_fingerprint text;

  v_pre_claim_now timestamptz;
  v_decision_now timestamptz;
  v_actual_claim_at timestamptz;
  v_claimed_key text;
  v_idem_row public.room_creation_idempotency%ROWTYPE;

  v_quiz public.quizzes%ROWTYPE;
  v_comp_mode public.competition_mode;
  v_attempt integer;
  v_code text;
  v_constraint_name text;
  v_room public.rooms%ROWTYPE;
  v_teams_json jsonb := '[]'::jsonb;

  v_team_colors CONSTANT public.team_color[] := ARRAY[
    'purple'::public.team_color,
    'blue'::public.team_color,
    'yellow'::public.team_color,
    'coral'::public.team_color
  ];
  v_team_names CONSTANT text[] := ARRAY[
    'Purple Rockets',
    'Blue Comets',
    'Yellow Stars',
    'Coral Flames'
  ];
  v_slot integer;
BEGIN
  -- Step 1: Validate actor & active profile (1. profiles FOR KEY SHARE)
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  -- Step 2: Validate key format and structural parameters
  v_idem_key := NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), '');
  IF v_idem_key IS NULL OR v_idem_key !~ '^[a-zA-Z0-9:_-]{16,128}$' THEN
    RAISE EXCEPTION 'Invalid idempotency key format (invalid_idempotency_key).' USING ERRCODE = '22023';
  END IF;

  IF p_quiz_id IS NULL THEN
    RAISE EXCEPTION 'p_quiz_id is required.' USING ERRCODE = '22023';
  END IF;

  v_settings := COALESCE(p_settings, '{}'::jsonb);
  IF pg_catalog.jsonb_typeof(v_settings) <> 'object' THEN
    RAISE EXCEPTION 'p_settings must be a JSON object.' USING ERRCODE = '22023';
  END IF;

  -- Step 3: Compute deterministic SHA-256 fingerprint from business payload inputs
  v_canonical_payload := pg_catalog.jsonb_build_object(
    'quiz_id', p_quiz_id,
    'competition_mode', p_competition_mode,
    'settings', v_settings,
    'max_players', p_max_players,
    'team_count', p_team_count
  );
  v_fingerprint := pg_catalog.encode(
    extensions.digest(pg_catalog.convert_to(v_canonical_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  -- Step 4: Atomically claim idempotency key (blocks concurrent transactions on same key)
  v_pre_claim_now := pg_catalog.clock_timestamp();

  INSERT INTO public.room_creation_idempotency (
    idempotency_key,
    actor_auth_id,
    request_fingerprint,
    room_id,
    created_at,
    expires_at,
    retention_until
  )
  VALUES (
    v_idem_key,
    p_actor_auth_id,
    v_fingerprint,
    NULL,
    v_pre_claim_now,
    v_pre_claim_now + interval '24 hours',
    v_pre_claim_now + interval '7 days'
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING idempotency_key INTO v_claimed_key;

  -- Step 5: Existing key / tombstone path (never re-validates quizzes)
  IF v_claimed_key IS NULL THEN
    -- Capture fresh timestamp AFTER any lock wait on INSERT ... ON CONFLICT
    v_decision_now := pg_catalog.clock_timestamp();

    SELECT *
      INTO v_idem_row
      FROM public.room_creation_idempotency i
     WHERE i.idempotency_key = v_idem_key;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Idempotency record unavailable (idempotency_result_unavailable).' USING ERRCODE = 'P0001';
    END IF;

    IF v_idem_row.actor_auth_id IS DISTINCT FROM p_actor_auth_id THEN
      RAISE EXCEPTION 'Idempotency key belongs to another actor (idempotency_key_actor_mismatch).'
        USING ERRCODE = '42501';
    END IF;

    IF v_idem_row.request_fingerprint IS DISTINCT FROM v_fingerprint THEN
      RAISE EXCEPTION 'Idempotency key payload mismatch (idempotency_key_payload_mismatch).'
        USING ERRCODE = '22023';
    END IF;

    IF v_decision_now > v_idem_row.expires_at THEN
      RAISE EXCEPTION 'Idempotency key has expired (idempotency_key_expired).'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_idem_row.room_id IS NULL THEN
      RAISE EXCEPTION 'Idempotency room result is unavailable (idempotency_result_unavailable).'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT *
      INTO v_room
      FROM public.rooms r
     WHERE r.id = v_idem_row.room_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Idempotency room result is unavailable (idempotency_result_unavailable).'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', t.id,
          'roomId', t.room_id,
          'name', t.name,
          'color', t.color,
          'slotIndex', t.slot_index
        )
        ORDER BY t.slot_index ASC
      ),
      '[]'::jsonb
    )
      INTO v_teams_json
      FROM public.teams t
     WHERE t.room_id = v_room.id;

    RETURN pg_catalog.jsonb_build_object(
      'roomId', v_room.id,
      'roomCode', v_room.room_code,
      'quizId', v_room.quiz_id,
      'hostAuthId', v_room.host_auth_id,
      'gameMode', v_room.game_mode,
      'competitionMode', v_room.competition_mode,
      'roomStatus', v_room.status,
      'settings', v_room.settings,
      'isLocked', v_room.is_locked,
      'maxPlayers', v_room.max_players,
      'createdAt', v_room.created_at,
      'teams', v_teams_json,
      'idempotentHit', true
    );
  END IF;

  -- Step 6: New claim succeeded -> capture actual post-wait claim timestamp
  v_actual_claim_at := pg_catalog.clock_timestamp();

  IF p_max_players IS NULL OR p_max_players < 2 OR p_max_players > 200 THEN
    RAISE EXCEPTION 'max_players must be between 2 and 200.' USING ERRCODE = '22023';
  END IF;

  IF p_team_count IS NULL OR p_team_count < 2 OR p_team_count > 4 THEN
    RAISE EXCEPTION 'team_count must be between 2 and 4.' USING ERRCODE = '22023';
  END IF;

  -- Lock 2. quizzes FOR SHARE and validate ownership, non-deleted state & >= 1 question
  SELECT *
    INTO v_quiz
    FROM public.quizzes q
   WHERE q.id = p_quiz_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quiz % not found.', p_quiz_id USING ERRCODE = 'P0002';
  END IF;

  IF v_quiz.owner_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Not authorized to host quiz %.', p_quiz_id USING ERRCODE = '42501';
  END IF;

  IF v_quiz.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot create room from soft-deleted quiz (quiz_deleted).' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.quiz_questions qq
     WHERE qq.quiz_id = p_quiz_id
  ) THEN
    RAISE EXCEPTION 'Quiz must have at least 1 question (quiz_has_no_questions).' USING ERRCODE = '22023';
  END IF;

  v_comp_mode := COALESCE(p_competition_mode, v_quiz.default_competition_mode);

  -- Allocate unique active room_code (max 10 attempts on rooms_active_code_uidx)
  FOR v_attempt IN 1..10 LOOP
    BEGIN
      v_code := public.fn_generate_room_code();

      INSERT INTO public.rooms (
        room_code,
        quiz_id,
        host_auth_id,
        game_mode,
        competition_mode,
        status,
        settings,
        is_locked,
        max_players,
        created_at,
        updated_at
      )
      VALUES (
        v_code,
        p_quiz_id,
        p_actor_auth_id,
        v_quiz.game_mode,
        v_comp_mode,
        'waiting'::public.room_status,
        v_settings,
        false,
        p_max_players,
        v_actual_claim_at,
        v_actual_claim_at
      )
      RETURNING * INTO v_room;

      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'rooms_active_code_uidx' THEN
        IF v_attempt >= 10 THEN
          RAISE EXCEPTION 'Unable to allocate unique room code (room_code_allocation_failed).'
            USING ERRCODE = 'P0001';
        END IF;
      ELSE
        RAISE;
      END IF;
    END;
  END LOOP;

  IF v_comp_mode = 'team_battle'::public.competition_mode THEN
    FOR v_slot IN 0..(p_team_count - 1) LOOP
      INSERT INTO public.teams (
        room_id,
        name,
        color,
        slot_index,
        created_at
      )
      VALUES (
        v_room.id,
        v_team_names[v_slot + 1],
        v_team_colors[v_slot + 1],
        v_slot,
        v_actual_claim_at
      );
    END LOOP;

    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', t.id,
          'roomId', t.room_id,
          'name', t.name,
          'color', t.color,
          'slotIndex', t.slot_index
        )
        ORDER BY t.slot_index ASC
      ),
      '[]'::jsonb
    )
      INTO v_teams_json
      FROM public.teams t
     WHERE t.room_id = v_room.id;
  END IF;

  -- Finalize claimed idempotency record with actual post-wait claim timestamps and room_id
  UPDATE public.room_creation_idempotency
     SET room_id = v_room.id,
         created_at = v_actual_claim_at,
         expires_at = v_actual_claim_at + interval '24 hours',
         retention_until = v_actual_claim_at + interval '7 days'
   WHERE idempotency_key = v_idem_key;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'roomCode', v_room.room_code,
    'quizId', v_room.quiz_id,
    'hostAuthId', v_room.host_auth_id,
    'gameMode', v_room.game_mode,
    'competitionMode', v_room.competition_mode,
    'roomStatus', v_room.status,
    'settings', v_room.settings,
    'isLocked', v_room.is_locked,
    'maxPlayers', v_room.max_players,
    'createdAt', v_room.created_at,
    'teams', v_teams_json,
    'idempotentHit', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Server-only RPC: prepare_rematch_lobby
--    Single source of truth for completed -> waiting rematch transition.
--    Allocates a fresh room_code once; idempotent retry keeps existing code.
--    Does NOT create game_sessions (handled in Sprint 3B.2B-4).
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prepare_rematch_lobby(
  p_actor_auth_id uuid,
  p_room_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_room public.rooms%ROWTYPE;
  v_session_count integer := 0;
  v_unfinished_count integer := 0;
  v_previous_code text;
  v_new_code text;
  v_attempt integer;
  v_constraint_name text;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_room_id IS NULL THEN
    RAISE EXCEPTION 'p_room_id is required.' USING ERRCODE = '22023';
  END IF;

  -- Lock 3. rooms FOR UPDATE
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = p_room_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room % not found (room_not_found).', p_room_id USING ERRCODE = 'P0002';
  END IF;

  IF v_room.host_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Only room host can prepare rematch (not_room_host).' USING ERRCODE = '42501';
  END IF;

  IF v_room.status = 'closed'::public.room_status THEN
    RAISE EXCEPTION 'Closed room cannot prepare rematch (invalid_room_state).' USING ERRCODE = 'P0001';
  END IF;

  -- Lock 4. game_sessions ORDER BY id ASC FOR SHARE before counting
  PERFORM 1
     FROM public.game_sessions gs
    WHERE gs.room_id = p_room_id
    ORDER BY gs.id ASC
    FOR SHARE;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (WHERE gs.phase <> 'finished'::public.engine_phase)::integer
    INTO v_session_count, v_unfinished_count
    FROM public.game_sessions gs
   WHERE gs.room_id = p_room_id;

  IF v_unfinished_count > 0 THEN
    RAISE EXCEPTION 'Active game session must finish before rematch (active_session_exists).'
      USING ERRCODE = 'P0001';
  END IF;

  -- Idempotent retry guard: already waiting after at least one finished session
  IF v_room.status = 'waiting'::public.room_status THEN
    IF v_session_count = 0 THEN
      RAISE EXCEPTION 'Room has not completed a session yet (room_not_completed).'
        USING ERRCODE = 'P0001';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'roomId', v_room.id,
      'previousRoomCode', v_room.room_code,
      'roomCode', v_room.room_code,
      'codeRegenerated', false,
      'alreadyPrepared', true,
      'roomStatus', v_room.status,
      'isLocked', v_room.is_locked
    );
  END IF;

  IF v_room.status <> 'completed'::public.room_status THEN
    RAISE EXCEPTION 'Room status % cannot prepare rematch lobby (invalid_room_state).', v_room.status
      USING ERRCODE = 'P0001';
  END IF;

  v_previous_code := v_room.room_code;

  FOR v_attempt IN 1..10 LOOP
    BEGIN
      v_new_code := public.fn_generate_room_code();

      UPDATE public.rooms
         SET room_code = v_new_code,
             status = 'waiting'::public.room_status,
             is_locked = false,
             updated_at = v_now
       WHERE id = p_room_id
       RETURNING * INTO v_room;

      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'rooms_active_code_uidx' THEN
        IF v_attempt >= 10 THEN
          RAISE EXCEPTION 'Unable to allocate unique room code (room_code_allocation_failed).'
            USING ERRCODE = 'P0001';
        END IF;
      ELSE
        RAISE;
      END IF;
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'previousRoomCode', v_previous_code,
    'roomCode', v_room.room_code,
    'codeRegenerated', true,
    'alreadyPrepared', false,
    'roomStatus', v_room.status,
    'isLocked', v_room.is_locked
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Server-only RPC: join_room_by_code
--    Uses room_code only as active lookup key; enforces auth.uid()-bound actor,
--    kick block, max_players, active nickname uniqueness, reconnect (left_at IS NULL),
--    and rejoin via UPDATE on existing row when left_at IS NOT NULL.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.join_room_by_code(
  p_actor_auth_id uuid,
  p_room_code text,
  p_nickname text,
  p_avatar_emoji text DEFAULT '🚀'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code text;
  v_nickname text;
  v_avatar text;
  v_room_id uuid;
  v_room public.rooms%ROWTYPE;
  v_existing public.room_players%ROWTYPE;
  v_player public.room_players%ROWTYPE;
  v_active_count integer := 0;
  v_join_kind text;
  v_team_id uuid;
  v_constraint_name text;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  v_code := pg_catalog.regexp_replace(
    pg_catalog.upper(pg_catalog.btrim(COALESCE(p_room_code, ''))),
    '[^A-Z0-9]',
    '',
    'g'
  );
  IF v_code !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$' THEN
    RAISE EXCEPTION 'Invalid room code format (invalid_room_code).' USING ERRCODE = '22023';
  END IF;

  v_nickname := pg_catalog.btrim(COALESCE(p_nickname, ''));
  v_avatar := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_avatar_emoji, '')), ''), '🚀');
  IF pg_catalog.char_length(v_avatar) > 8 THEN
    RAISE EXCEPTION 'Avatar emoji must be 8 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  -- Active room lookup (at most 1 row guaranteed by rooms_active_code_uidx)
  SELECT r.id
    INTO v_room_id
    FROM public.rooms r
   WHERE r.room_code = v_code
     AND r.status NOT IN ('completed'::public.room_status, 'closed'::public.room_status);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active room not found for code % (room_not_found).', v_code USING ERRCODE = 'P0002';
  END IF;

  -- Lock 3. rooms FOR UPDATE and re-verify active room code & state
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = v_room_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_room.status IN ('completed'::public.room_status, 'closed'::public.room_status)
     OR v_room.room_code <> v_code THEN
    RAISE EXCEPTION 'Active room not found for code % (room_not_found).', v_code USING ERRCODE = 'P0002';
  END IF;

  -- Lock 6. room_players row for this actor in this room if present
  SELECT *
    INTO v_existing
    FROM public.room_players rp
   WHERE rp.room_id = v_room.id
     AND rp.auth_user_id = p_actor_auth_id
   FOR UPDATE;

  IF FOUND THEN
    -- Branch 1: Kicked players can NEVER rejoin
    IF v_existing.connection_status = 'kicked'::public.player_connection_status THEN
      RAISE EXCEPTION 'Player was kicked from this room (player_kicked).' USING ERRCODE = '42501';
    END IF;

    IF v_existing.left_at IS NULL THEN
      -- Branch 3: Active/disconnected reconnect (allowed even if locked or in progress)
      IF v_room.status = 'waiting'::public.room_status THEN
        IF v_nickname !~ '^[a-zA-Z0-9 _-]{2,20}$' THEN
          RAISE EXCEPTION 'Invalid nickname format (invalid_nickname).' USING ERRCODE = '22023';
        END IF;

        BEGIN
          UPDATE public.room_players
             SET nickname = v_nickname,
                 avatar_emoji = v_avatar,
                 is_connected = true,
                 connection_status = 'active'::public.player_connection_status,
                 last_seen_at = v_now
           WHERE id = v_existing.id
           RETURNING * INTO v_player;
        EXCEPTION WHEN unique_violation THEN
          GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
          IF v_constraint_name = 'room_players_active_nickname_uidx' THEN
            RAISE EXCEPTION 'Nickname is already taken in this room (nickname_taken).' USING ERRCODE = '23505';
          END IF;
          RAISE;
        END;
      ELSE
        -- Keep existing nickname/avatar identity mid-game
        UPDATE public.room_players
           SET is_connected = true,
               connection_status = 'active'::public.player_connection_status,
               last_seen_at = v_now
         WHERE id = v_existing.id
         RETURNING * INTO v_player;
      END IF;

      v_join_kind := 'reconnect';
    ELSE
      -- Branch 4: Rejoin after explicit leave_room() -> MUST UPDATE existing row
      IF v_room.status <> 'waiting'::public.room_status THEN
        RAISE EXCEPTION 'Room is not accepting new admissions (room_not_waiting).' USING ERRCODE = 'P0001';
      END IF;

      IF v_room.is_locked THEN
        RAISE EXCEPTION 'Room lobby is locked (room_locked).' USING ERRCODE = '42501';
      END IF;

      SELECT pg_catalog.count(*)::integer
        INTO v_active_count
        FROM public.room_players rp
       WHERE rp.room_id = v_room.id
         AND rp.left_at IS NULL
         AND rp.connection_status <> 'kicked'::public.player_connection_status;

      IF v_active_count >= v_room.max_players THEN
        RAISE EXCEPTION 'Room has reached maximum capacity (room_full).' USING ERRCODE = 'P0001';
      END IF;

      IF v_nickname !~ '^[a-zA-Z0-9 _-]{2,20}$' THEN
        RAISE EXCEPTION 'Invalid nickname format (invalid_nickname).' USING ERRCODE = '22023';
      END IF;

      BEGIN
        UPDATE public.room_players
           SET left_at = NULL,
               connection_status = 'active'::public.player_connection_status,
               is_connected = true,
               last_seen_at = v_now,
               nickname = v_nickname,
               avatar_emoji = v_avatar
         WHERE id = v_existing.id
         RETURNING * INTO v_player;
      EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
        IF v_constraint_name = 'room_players_active_nickname_uidx' THEN
          RAISE EXCEPTION 'Nickname is already taken in this room (nickname_taken).' USING ERRCODE = '23505';
        END IF;
        RAISE;
      END;

      v_join_kind := 'rejoin';
    END IF;
  ELSE
    -- Branch 2: Fresh join -> INSERT new room_players row
    IF v_room.status <> 'waiting'::public.room_status THEN
      RAISE EXCEPTION 'Room is not accepting new players (room_not_waiting).' USING ERRCODE = 'P0001';
    END IF;

    IF v_room.is_locked THEN
      RAISE EXCEPTION 'Room lobby is locked (room_locked).' USING ERRCODE = '42501';
    END IF;

    SELECT pg_catalog.count(*)::integer
      INTO v_active_count
      FROM public.room_players rp
     WHERE rp.room_id = v_room.id
       AND rp.left_at IS NULL
       AND rp.connection_status <> 'kicked'::public.player_connection_status;

    IF v_active_count >= v_room.max_players THEN
      RAISE EXCEPTION 'Room has reached maximum capacity (room_full).' USING ERRCODE = 'P0001';
    END IF;

    IF v_nickname !~ '^[a-zA-Z0-9 _-]{2,20}$' THEN
      RAISE EXCEPTION 'Invalid nickname format (invalid_nickname).' USING ERRCODE = '22023';
    END IF;

    BEGIN
      INSERT INTO public.room_players (
        room_id,
        auth_user_id,
        nickname,
        avatar_emoji,
        is_connected,
        connection_status,
        last_seen_at,
        joined_at,
        left_at
      )
      VALUES (
        v_room.id,
        p_actor_auth_id,
        v_nickname,
        v_avatar,
        true,
        'active'::public.player_connection_status,
        v_now,
        v_now,
        NULL
      )
      RETURNING * INTO v_player;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint_name = CONSTRAINT_NAME;
      IF v_constraint_name = 'room_players_active_nickname_uidx' THEN
        RAISE EXCEPTION 'Nickname is already taken in this room (nickname_taken).' USING ERRCODE = '23505';
      END IF;
      RAISE;
    END;

    v_join_kind := 'fresh';
  END IF;

  SELECT tm.team_id
    INTO v_team_id
    FROM public.team_members tm
   WHERE tm.room_id = v_room.id
     AND tm.room_player_id = v_player.id;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'roomCode', v_room.room_code,
    'quizId', v_room.quiz_id,
    'gameMode', v_room.game_mode,
    'competitionMode', v_room.competition_mode,
    'roomStatus', v_room.status,
    'roomPlayerId', v_player.id,
    'nickname', v_player.nickname,
    'avatarEmoji', v_player.avatar_emoji,
    'connectionStatus', v_player.connection_status,
    'teamId', v_team_id,
    'joinKind', v_join_kind,
    'reconnected', (v_join_kind = 'reconnect')
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Server-only RPC: kick_room_player
--    Marks player kicked; clears team_members only when status = 'waiting'.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.kick_room_player(
  p_actor_auth_id uuid,
  p_room_id uuid,
  p_room_player_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_room public.rooms%ROWTYPE;
  v_player public.room_players%ROWTYPE;
  v_already_kicked boolean := false;
BEGIN
  PERFORM public.fn_assert_active_profile(p_actor_auth_id);

  IF p_room_id IS NULL OR p_room_player_id IS NULL THEN
    RAISE EXCEPTION 'p_room_id and p_room_player_id are required.' USING ERRCODE = '22023';
  END IF;

  -- Lock 3. rooms FOR UPDATE
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = p_room_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room % not found (room_not_found).', p_room_id USING ERRCODE = 'P0002';
  END IF;

  IF v_room.host_auth_id IS DISTINCT FROM p_actor_auth_id THEN
    RAISE EXCEPTION 'Only room host can kick players (not_room_host).' USING ERRCODE = '42501';
  END IF;

  IF v_room.status = 'closed'::public.room_status THEN
    RAISE EXCEPTION 'Cannot kick player in closed room (room_closed).' USING ERRCODE = 'P0001';
  END IF;

  -- Lock 6. room_players FOR UPDATE
  SELECT *
    INTO v_player
    FROM public.room_players rp
   WHERE rp.id = p_room_player_id
     AND rp.room_id = p_room_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player % not found in room % (player_not_in_room).', p_room_player_id, p_room_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_player.connection_status = 'kicked'::public.player_connection_status THEN
    v_already_kicked := true;
  ELSE
    UPDATE public.room_players
       SET connection_status = 'kicked'::public.player_connection_status,
           is_connected = false,
           left_at = COALESCE(left_at, v_now),
           last_seen_at = v_now
     WHERE id = v_player.id
     RETURNING * INTO v_player;
  END IF;

  IF v_room.status = 'waiting'::public.room_status THEN
    DELETE FROM public.team_members tm
     WHERE tm.room_id = p_room_id
       AND tm.room_player_id = v_player.id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'roomPlayerId', v_player.id,
    'connectionStatus', v_player.connection_status,
    'leftAt', v_player.left_at,
    'alreadyKicked', v_already_kicked
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Client RPC: leave_room (authenticated ONLY)
--    Preserves 'kicked' status; clears team_members only when status = 'waiting'.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.leave_room(p_room_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_room public.rooms%ROWTYPE;
  v_player public.room_players%ROWTYPE;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  IF p_room_id IS NULL THEN
    RAISE EXCEPTION 'p_room_id is required.' USING ERRCODE = '22023';
  END IF;

  -- Lock 3. rooms FOR SHARE
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = p_room_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room % not found (room_not_found).', p_room_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock 6. room_players FOR UPDATE
  SELECT *
    INTO v_player
    FROM public.room_players rp
   WHERE rp.room_id = p_room_id
     AND rp.auth_user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Caller is not a member of room % (not_room_member).', p_room_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_player.connection_status = 'kicked'::public.player_connection_status THEN
    RAISE EXCEPTION 'Player was kicked from this room (player_kicked).' USING ERRCODE = '42501';
  END IF;

  IF v_player.left_at IS NOT NULL THEN
    IF v_room.status = 'waiting'::public.room_status THEN
      DELETE FROM public.team_members tm
       WHERE tm.room_id = p_room_id
         AND tm.room_player_id = v_player.id;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'roomId', v_room.id,
      'roomPlayerId', v_player.id,
      'connectionStatus', v_player.connection_status,
      'leftAt', v_player.left_at,
      'alreadyLeft', true
    );
  END IF;

  UPDATE public.room_players
     SET left_at = v_now,
         is_connected = false,
         connection_status = 'disconnected'::public.player_connection_status,
         last_seen_at = v_now
   WHERE id = v_player.id
   RETURNING * INTO v_player;

  IF v_room.status = 'waiting'::public.room_status THEN
    DELETE FROM public.team_members tm
     WHERE tm.room_id = p_room_id
       AND tm.room_player_id = v_player.id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'roomPlayerId', v_player.id,
    'connectionStatus', v_player.connection_status,
    'leftAt', v_player.left_at,
    'alreadyLeft', false
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Client RPC: heartbeat_room_player (authenticated ONLY)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.heartbeat_room_player(p_room_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_room public.rooms%ROWTYPE;
  v_player public.room_players%ROWTYPE;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  IF p_room_id IS NULL THEN
    RAISE EXCEPTION 'p_room_id is required.' USING ERRCODE = '22023';
  END IF;

  -- Lock 3. rooms FOR SHARE
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = p_room_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room % not found (room_not_found).', p_room_id USING ERRCODE = 'P0002';
  END IF;

  IF v_room.status = 'closed'::public.room_status THEN
    RAISE EXCEPTION 'Room is closed (room_closed).' USING ERRCODE = 'P0001';
  END IF;

  -- Lock 6. room_players FOR UPDATE
  SELECT *
    INTO v_player
    FROM public.room_players rp
   WHERE rp.room_id = p_room_id
     AND rp.auth_user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Caller is not a member of room % (not_room_member).', p_room_id
      USING ERRCODE = '42501';
  END IF;

  IF v_player.connection_status = 'kicked'::public.player_connection_status THEN
    RAISE EXCEPTION 'Player was kicked from this room (player_kicked).' USING ERRCODE = '42501';
  END IF;

  IF v_player.left_at IS NOT NULL THEN
    RAISE EXCEPTION 'Player has left this room (player_left_room).' USING ERRCODE = '42501';
  END IF;

  UPDATE public.room_players
     SET last_seen_at = v_now,
         is_connected = true,
         connection_status = 'active'::public.player_connection_status
   WHERE id = v_player.id
   RETURNING * INTO v_player;

  RETURN pg_catalog.jsonb_build_object(
    'roomId', v_room.id,
    'roomPlayerId', v_player.id,
    'lastSeenAt', v_player.last_seen_at,
    'connectionStatus', v_player.connection_status,
    'isConnected', v_player.is_connected
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Client RPC: assign_team (authenticated ONLY)
--    Lock order: 1. profiles -> 3. rooms -> 6. room_players -> teams -> team_members
--    Host requires explicit p_target_player_id; non-host defaults NULL to self
--    and rejects assigning other players.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.assign_team(
  p_room_id uuid,
  p_team_id uuid,
  p_target_player_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_room public.rooms%ROWTYPE;
  v_player public.room_players%ROWTYPE;
  v_team public.teams%ROWTYPE;
  v_member public.team_members%ROWTYPE;
  v_target_rp_id uuid;
BEGIN
  PERFORM public.fn_assert_active_profile(v_uid);

  IF p_room_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'p_room_id and p_team_id are required.' USING ERRCODE = '22023';
  END IF;

  -- Lock 3. rooms FOR SHARE
  SELECT *
    INTO v_room
    FROM public.rooms r
   WHERE r.id = p_room_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room % not found (room_not_found).', p_room_id USING ERRCODE = 'P0002';
  END IF;

  IF v_room.competition_mode <> 'team_battle'::public.competition_mode THEN
    RAISE EXCEPTION 'Team assignment requires team_battle competition mode (invalid_competition_mode).'
      USING ERRCODE = '22023';
  END IF;

  IF v_room.status <> 'waiting'::public.room_status THEN
    RAISE EXCEPTION 'Teams can only be assigned while room is waiting (invalid_room_state).'
      USING ERRCODE = 'P0001';
  END IF;

  -- Lock 6. room_players FOR SHARE and validate host vs non-host target rules
  IF v_room.host_auth_id = v_uid THEN
    IF p_target_player_id IS NULL THEN
      RAISE EXCEPTION 'Target player ID is required when host assigns team (target_player_required).'
        USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_player
      FROM public.room_players rp
     WHERE rp.id = p_target_player_id
       AND rp.room_id = p_room_id
     FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target player % is not a member of room % (player_not_in_room).', p_target_player_id, p_room_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_player.connection_status = 'kicked'::public.player_connection_status
       OR v_player.left_at IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot assign team to inactive or kicked player (player_inactive_or_kicked).'
        USING ERRCODE = '42501';
    END IF;

    v_target_rp_id := v_player.id;
  ELSE
    SELECT *
      INTO v_player
      FROM public.room_players rp
     WHERE rp.room_id = p_room_id
       AND rp.auth_user_id = v_uid
     FOR SHARE;

    IF NOT FOUND
       OR v_player.connection_status = 'kicked'::public.player_connection_status
       OR v_player.left_at IS NOT NULL THEN
      RAISE EXCEPTION 'Caller is not an active member of room % (not_room_member).', p_room_id
        USING ERRCODE = '42501';
    END IF;

    IF p_target_player_id IS NOT NULL AND p_target_player_id IS DISTINCT FROM v_player.id THEN
      RAISE EXCEPTION 'Players cannot assign teams for other players (cannot_assign_other_player).'
        USING ERRCODE = '42501';
    END IF;

    v_target_rp_id := v_player.id;
  END IF;

  -- Lock teams row FOR SHARE (after 6. room_players) and verify same room
  SELECT *
    INTO v_team
    FROM public.teams t
   WHERE t.id = p_team_id
     AND t.room_id = p_room_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % does not belong to room % (team_not_in_room).', p_team_id, p_room_id
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.team_members (
    team_id,
    room_id,
    room_player_id,
    assigned_at
  )
  VALUES (
    v_team.id,
    v_room.id,
    v_target_rp_id,
    v_now
  )
  ON CONFLICT (room_id, room_player_id) DO UPDATE
    SET team_id = EXCLUDED.team_id,
        assigned_at = EXCLUDED.assigned_at
  RETURNING * INTO v_member;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_member.id,
    'roomId', v_member.room_id,
    'teamId', v_member.team_id,
    'teamColor', v_team.color,
    'teamName', v_team.name,
    'roomPlayerId', v_member.room_player_id,
    'assignedAt', v_member.assigned_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- Least-privilege EXECUTE grants for all 9 functions
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.fn_generate_room_code() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_assert_active_profile(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_room(uuid, uuid, text, public.competition_mode, jsonb, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prepare_rematch_lobby(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.join_room_by_code(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kick_room_player(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.leave_room(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.heartbeat_room_player(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.assign_team(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Edge Function / server-only RPCs: service_role ONLY
GRANT EXECUTE ON FUNCTION public.create_room(uuid, uuid, text, public.competition_mode, jsonb, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.prepare_rematch_lobby(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_room_by_code(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.kick_room_player(uuid, uuid, uuid) TO service_role;

-- Client-facing RPCs: authenticated ONLY
GRANT EXECUTE ON FUNCTION public.leave_room(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_room_player(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_team(uuid, uuid, uuid) TO authenticated;
