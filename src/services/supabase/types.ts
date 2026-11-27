import type {
  CompetitionMode,
  GameMode,
  GradeLevel,
  RoomStatus,
} from '../../game-engine/contracts';

/**
 * Placeholder Supabase PostgreSQL schema definitions for Sprint 1.
 * Authoritative tables, RLS policies, and RPC/Edge Function contracts
 * will be provisioned and generated in Sprint 3/4.
 */
export interface Database {
  public: {
    Tables: {
      quizzes: {
        Row: {
          id: string;
          owner_auth_id: string;
          title: string;
          subject: string;
          grade_level: GradeLevel;
          game_mode: GameMode;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          owner_auth_id: string;
          title: string;
          subject: string;
          grade_level: GradeLevel;
          game_mode: GameMode;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Database['public']['Tables']['quizzes']['Insert']>;
      };
      game_sessions: {
        Row: {
          id: string;
          room_code: string;
          quiz_id: string;
          host_auth_id: string;
          game_mode: GameMode;
          competition_mode: CompetitionMode;
          status: RoomStatus;
          current_question_index: number;
          question_started_at: string | null;
          created_at: string;
          ended_at: string | null;
        };
        Insert: {
          id?: string;
          room_code: string;
          quiz_id: string;
          host_auth_id: string;
          game_mode: GameMode;
          competition_mode: CompetitionMode;
          status?: RoomStatus;
          current_question_index?: number;
          question_started_at?: string | null;
          created_at?: string;
          ended_at?: string | null;
        };
        Update: Partial<Database['public']['Tables']['game_sessions']['Insert']>;
      };
      players: {
        Row: {
          id: string;
          session_id: string;
          auth_user_id: string;
          nickname: string;
          team_id: string | null;
          score: number;
          streak: number;
          is_connected: boolean;
          joined_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          auth_user_id: string;
          nickname: string;
          team_id?: string | null;
          score?: number;
          streak?: number;
          is_connected?: boolean;
          joined_at?: string;
        };
        Update: Partial<Database['public']['Tables']['players']['Insert']>;
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
  };
}

export interface SupabaseIntegrationCapabilities {
  anonymousAuth: string;
  postgresPersistence: string;
  realtimeSync: string;
  edgeFunctions: string;
}

export const SUPABASE_INTEGRATION_PLAN: SupabaseIntegrationCapabilities = {
  anonymousAuth:
    'Planned (Sprint 3): Guest Teacher and Guest Player sessions via signInAnonymously().',
  postgresPersistence:
    'Planned (Sprint 3): Quizzes, questions, rooms, players, teams, and score_events tables with RLS.',
  realtimeSync:
    'Planned (Sprint 3): Room presence, player roster updates, and question phase broadcasts.',
  edgeFunctions:
    'Planned (Sprint 3/4): Authoritative answer validation, server-side scoring, and room code creation.',
};
