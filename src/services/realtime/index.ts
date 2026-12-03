import type { EnginePhase } from '../../game-engine/core';
import type {
  CompetitionMode,
  PlayerConnectionStatus,
  QuestionType,
  RoomStatus,
  Team,
} from '../../game-engine/contracts';
import { isSupabaseConfigured } from '../supabase';

export type RealtimeChannelTopic = `room:${string}`;
export type RoomTeamColor = Team['color'];

/**
 * Safe Presence metadata shared on private `room:<ROOM_CODE>` channels.
 * - Players MUST use `public.room_players.id` as `playerId`.
 * - Hosts MUST use a safe non-auth identifier (e.g. `'host'`).
 * - NEVER include `auth.uid()`, `host_auth_id`, or `auth_user_id`.
 */
export interface PresenceMemberState {
  playerId: string;
  nickname: string;
  teamId?: string;
  role: 'host' | 'player';
  connectionStatus: Extract<PlayerConnectionStatus, 'active' | 'reconnecting'>;
  onlineAt: string;
}

/** V1 exposes empty/omitted option metadata only to prevent accidental answer-key leakage. */
export type PublicOptionMetadata = Readonly<Record<string, never>>;

export interface SanitizedQuestionOption {
  id: string;
  label: string;
  optionMetadata?: PublicOptionMetadata;
}

export interface QuestionOptionCount {
  optionId: string;
  count: number;
}

export interface BroadcastIndividualStanding {
  rank: number;
  roomPlayerId: string;
  nickname: string;
  avatarEmoji: string;
  totalScore: number;
  teamId?: string | null;
  teamColor?: RoomTeamColor | null;
}

export interface BroadcastTeamStanding {
  teamId: string;
  teamName: string;
  color: RoomTeamColor;
  totalScore: number;
  memberCount: number;
  averageScore: number;
}

export type RosterUpdateAction =
  'joined' | 'reconnected' | 'rejoined' | 'left' | 'kicked' | 'team_assigned';

/**
 * Canonical server-emitted Broadcast events (`service_role` only; client Broadcast INSERT is denied).
 * `emittedAt` is recorded for observability only, NOT as a strict transaction ordering guarantee;
 * clients treat PostgreSQL as the source of truth and reconcile state on mismatch/reconnect.
 */
export type RoomBroadcastEvent =
  | {
      type: 'player:roster_updated';
      roomId: string;
      action: RosterUpdateAction;
      roomPlayerId: string;
      nickname?: string;
      avatarEmoji?: string;
      connectionStatus?: PlayerConnectionStatus;
      teamId?: string | null;
      joinKind?: 'fresh' | 'reconnect' | 'rejoin';
      requiresRosterResync?: boolean;
      emittedAt: string;
    }
  | {
      type: 'room:status_changed';
      roomId: string;
      roomStatus: RoomStatus;
      phase?: EnginePhase;
      sessionId?: string;
      isLocked?: boolean;
      totalQuestions?: number;
      emittedAt: string;
    }
  | {
      type: 'question:started';
      sessionId: string;
      sessionQuestionId: string;
      questionIndex: number;
      totalQuestions: number;
      questionType: QuestionType;
      prompt: string;
      publicOptions: SanitizedQuestionOption[];
      points: number;
      timeLimitSeconds: number;
      mediaUrl?: string | null;
      startedAt: string;
      closesAt: string;
      emittedAt: string;
    }
  | {
      type: 'answer:progress';
      sessionId: string;
      sessionQuestionId: string;
      answeredCount: number;
      activePlayerCount: number;
      emittedAt: string;
    }
  | {
      type: 'question:reviewed';
      sessionId: string;
      sessionQuestionId: string;
      phase: Extract<EnginePhase, 'question_review'>;
      questionType: QuestionType;
      /** Runtime validation per `questionType` MUST execute in the planned Edge Function before Broadcast (not yet implemented). */
      correctAnswer: unknown;
      explanation: string | null;
      optionDistribution: QuestionOptionCount[];
      emittedAt: string;
    }
  | {
      type: 'leaderboard:updated';
      sessionId: string;
      phase: Extract<EnginePhase, 'question_review' | 'leaderboard'>;
      individualStandings: BroadcastIndividualStanding[];
      teamStandings: BroadcastTeamStanding[];
      emittedAt: string;
    }
  | {
      type: 'session:completed';
      roomId: string;
      sessionId: string;
      competitionMode: CompetitionMode;
      phase: Extract<EnginePhase, 'finished'>;
      endedAt: string;
      emittedAt: string;
    }
  | {
      type: 'room:rematch_started';
      roomId: string;
      previousRoomCode: string;
      newRoomCode: string;
      roomStatus: Extract<RoomStatus, 'waiting' | 'starting'>;
      phase?: Extract<EnginePhase, 'countdown'>;
      sessionId?: string;
      emittedAt: string;
    };

export function buildRoomChannelTopic(roomCode: string): RealtimeChannelTopic {
  return `room:${roomCode.trim().toUpperCase()}`;
}

export interface RealtimeReadiness {
  mode: 'unconfigured' | 'ready_for_subscription';
  channelPrefix: 'room:';
  notes: string;
}

/**
 * Reports Realtime integration readiness without opening sockets or faking multiplayer state.
 * Actual channel subscriptions will be attached in a later integration sprint.
 */
export function getRealtimeReadiness(): RealtimeReadiness {
  if (!isSupabaseConfigured()) {
    return {
      mode: 'unconfigured',
      channelPrefix: 'room:',
      notes:
        'Realtime channel subscriptions are disabled until Supabase credentials are configured.',
    };
  }

  return {
    mode: 'ready_for_subscription',
    channelPrefix: 'room:',
    notes: 'Supabase client is configured; room channel subscriptions activate in a later sprint.',
  };
}
