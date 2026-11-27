import type { GameConfiguration, GameSession, Question, RoomStatus } from '../contracts';

export type EnginePhase =
  | 'idle'
  | 'lobby'
  | 'countdown'
  | 'question_active'
  | 'question_review'
  | 'leaderboard'
  | 'finished';

export interface EngineStateSnapshot {
  session: GameSession | null;
  phase: EnginePhase;
  currentQuestion: Question | null;
  remainingMs: number;
}

export interface GameEngineAdapter {
  readonly mode: GameConfiguration['gameMode'];
  mapRoomStatusToPhase: (status: RoomStatus) => EnginePhase;
}

export function mapRoomStatusToEnginePhase(status: RoomStatus): EnginePhase {
  switch (status) {
    case 'draft':
      return 'idle';
    case 'waiting':
      return 'lobby';
    case 'starting':
      return 'countdown';
    case 'in_progress':
      return 'question_active';
    case 'between_questions':
      return 'question_review';
    case 'completed':
    case 'closed':
      return 'finished';
  }
}
