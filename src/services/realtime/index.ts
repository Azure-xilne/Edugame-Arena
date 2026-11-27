import type { EnginePhase } from '../../game-engine/core';
import type { CompetitionMode, RoomStatus } from '../../game-engine/contracts';
import { isSupabaseConfigured } from '../supabase';

export type RealtimeChannelTopic = `room:${string}`;

export interface PresenceMemberState {
  playerId: string;
  nickname: string;
  teamId?: string;
  role: 'host' | 'player';
  onlineAt: string;
}

export type RoomBroadcastEvent =
  | { type: 'room:status_changed'; status: RoomStatus; phase: EnginePhase; emittedAt: string }
  | { type: 'question:started'; questionIndex: number; startedAt: string; durationSeconds: number }
  | { type: 'question:closed'; questionIndex: number }
  | { type: 'session:completed'; competitionMode: CompetitionMode; completedAt: string };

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
 * Actual channel subscriptions will be attached in Sprint 3.
 */
export function getRealtimeReadiness(): RealtimeReadiness {
  if (!isSupabaseConfigured()) {
    return {
      mode: 'unconfigured',
      channelPrefix: 'room:',
      notes:
        'Realtime channel subscriptions are disabled until Supabase credentials are configured in Sprint 3.',
    };
  }

  return {
    mode: 'ready_for_subscription',
    channelPrefix: 'room:',
    notes: 'Supabase client is configured; room channel subscriptions activate in Sprint 3.',
  };
}
