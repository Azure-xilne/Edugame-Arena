-- ============================================================================
-- Sprint 3B.2A — Migration 03: Multiplayer Rooms, Participants & Team Mode
-- Tables: rooms, room_players, teams, team_members
-- ============================================================================

-- 5. rooms
CREATE TABLE public.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text NOT NULL,
  quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE RESTRICT,
  host_auth_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  game_mode public.game_mode NOT NULL,
  competition_mode public.competition_mode NOT NULL DEFAULT 'individual',
  status public.room_status NOT NULL DEFAULT 'waiting',
  settings jsonb NOT NULL,
  is_locked boolean NOT NULL DEFAULT false,
  max_players integer NOT NULL DEFAULT 60,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,

  CONSTRAINT rooms_id_quiz_uk
    UNIQUE (id, quiz_id),
  CONSTRAINT rooms_room_code_format_chk
    CHECK (room_code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'),
  CONSTRAINT rooms_host_or_closed_chk
    CHECK (host_auth_id IS NOT NULL OR status = 'closed'),
  CONSTRAINT rooms_max_players_range_chk
    CHECK (max_players BETWEEN 2 AND 200)
);

-- Active rooms must hold globally unique room codes; completed/closed rooms release codes.
-- Rematches must allocate a fresh unique code inside the activating transaction.
CREATE UNIQUE INDEX rooms_active_code_uidx
  ON public.rooms (room_code)
  WHERE status NOT IN ('completed', 'closed');

CREATE INDEX rooms_quiz_id_idx
  ON public.rooms (quiz_id);

CREATE INDEX rooms_host_auth_id_idx
  ON public.rooms (host_auth_id);

CREATE TRIGGER trg_rooms_set_updated_at
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 6. room_players
CREATE TABLE public.room_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  auth_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  nickname text NOT NULL,
  avatar_emoji text NOT NULL DEFAULT '🚀',
  is_connected boolean NOT NULL DEFAULT true,
  connection_status public.player_connection_status NOT NULL DEFAULT 'active',
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,

  CONSTRAINT room_players_id_room_uk
    UNIQUE (id, room_id),
  CONSTRAINT room_players_nickname_format_chk
    CHECK (nickname ~ '^[a-zA-Z0-9 _-]{2,20}$'),
  CONSTRAINT room_players_avatar_len_chk
    CHECK (char_length(avatar_emoji) <= 8)
);

CREATE INDEX room_players_room_id_idx
  ON public.room_players (room_id);

CREATE INDEX room_players_auth_user_id_idx
  ON public.room_players (auth_user_id);

CREATE UNIQUE INDEX room_players_room_auth_uidx
  ON public.room_players (room_id, auth_user_id)
  WHERE auth_user_id IS NOT NULL;

CREATE UNIQUE INDEX room_players_active_nickname_uidx
  ON public.room_players (room_id, lower(nickname))
  WHERE left_at IS NULL AND connection_status <> 'kicked';

-- 7. teams
CREATE TABLE public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  name text NOT NULL,
  color public.team_color NOT NULL,
  slot_index integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT teams_id_room_uk
    UNIQUE (id, room_id),
  CONSTRAINT teams_name_len_chk
    CHECK (char_length(btrim(name)) BETWEEN 2 AND 32),
  CONSTRAINT teams_room_color_uk
    UNIQUE (room_id, color),
  CONSTRAINT teams_slot_range_chk
    CHECK (slot_index BETWEEN 0 AND 3),
  CONSTRAINT teams_room_slot_uk
    UNIQUE (room_id, slot_index)
);

CREATE INDEX teams_room_id_idx
  ON public.teams (room_id);

-- 8. team_members (enforces same-room team & player integrity + max 1 team per player)
CREATE TABLE public.team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  room_player_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT team_members_team_room_fk
    FOREIGN KEY (team_id, room_id)
    REFERENCES public.teams(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT team_members_player_room_fk
    FOREIGN KEY (room_player_id, room_id)
    REFERENCES public.room_players(id, room_id)
    ON DELETE CASCADE,
  CONSTRAINT team_members_room_player_uk
    UNIQUE (room_id, room_player_id)
);

CREATE INDEX team_members_team_id_idx
  ON public.team_members (team_id);
