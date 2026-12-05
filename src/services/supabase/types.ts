import type {
  CompetitionMode,
  GameMode,
  GradeLevel,
  PlayerConnectionStatus,
  QuestionType,
  RoomStatus,
} from '../../game-engine/contracts';

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

/** Matches PostgreSQL enum `public.user_role_hint` (Migration 01). */
export type UserRoleHint = 'guest_teacher' | 'guest_player';

/** Matches PostgreSQL enum `public.quiz_status` (Migration 01). */
export type DatabaseQuizStatus = 'draft' | 'ready' | 'archived';

/** Matches PostgreSQL enum `public.team_color` (Migration 01). */
export type TeamColor = 'purple' | 'blue' | 'yellow' | 'coral';

/** Matches PostgreSQL enum `public.engine_phase` (Migration 01). */
export type EnginePhase =
  | 'idle'
  | 'lobby'
  | 'countdown'
  | 'question_active'
  | 'question_review'
  | 'leaderboard'
  | 'finished';

/** Matches PostgreSQL enum `public.assignment_status` (Migration 11). */
export type AssignmentStatus = 'active' | 'closed' | 'archived';

/** Matches `public.quiz_assignment_attempts.status` CHECK constraint (Migration 11). */
export type SoloAttemptStatus = 'in_progress' | 'completed' | 'expired';

export interface ProfileRpcResponse {
  id: string;
  isAnonymous: boolean;
  lastRoleHint: UserRoleHint;
  displayName: string;
  avatarEmoji: string | null;
  legacyGuestTeacherId: string | null;
  deletionPendingAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CloudQuestionOptionResponse {
  id: string;
  orderIndex: number;
  label: string;
  isCorrect: boolean;
  optionMetadata: Record<string, Json>;
}

export interface CloudQuizQuestionResponse {
  id: string;
  quizId: string;
  orderIndex: number;
  type: QuestionType;
  prompt: string;
  correctAnswer: Json;
  explanation: string | null;
  points: number;
  timeLimitSeconds: number;
  mediaUrl: string | null;
  metadata: Record<string, Json>;
  options: CloudQuestionOptionResponse[];
}

export interface CloudQuizRpcResponse {
  id: string;
  ownerAuthId: string | null;
  legacyLocalId: string | null;
  title: string;
  description: string;
  subject: string;
  gradeLevel: GradeLevel;
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  status: DatabaseQuizStatus;
  modeConfig: Record<string, Json>;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  questions: CloudQuizQuestionResponse[];
}

export interface ImportLocalQuizMapping {
  legacyLocalId: string;
  quizId: string;
  status: 'imported' | 'already_imported';
}

export interface ImportLocalQuizFailure {
  index: number;
  legacyLocalId: string | null;
  sqlstate: string;
  reason: string;
}

export interface ImportLocalQuizzesRpcResponse {
  importedCount: number;
  alreadyImportedCount: number;
  failedCount: number;
  mappings: ImportLocalQuizMapping[];
  failures: ImportLocalQuizFailure[];
}

export interface SoftDeleteQuizRpcResponse {
  quizId: string;
  status: DatabaseQuizStatus;
  deletedAt: string;
  alreadyDeleted: boolean;
}

export interface AssignmentSettingsJson {
  enforceQuestionTimer: boolean;
  enableSpeedBonus: boolean;
  enableStreakBonus: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
}

export interface CreateQuizAssignmentRpcResponse {
  assignmentId: string;
  assignmentCode: string;
  quizId: string;
  teacherAuthId: string | null;
  title: string;
  status: AssignmentStatus;
  availableFrom: string;
  dueAt: string | null;
  maxAttempts: number | null;
  settings: AssignmentSettingsJson;
  questionCount: number;
  createdAt: string;
}

export interface UpdateAssignmentStatusRpcResponse {
  assignmentId: string;
  assignmentCode: string;
  status: AssignmentStatus;
  updatedAt: string;
}

/**
 * Authoritative Supabase PostgreSQL schema definitions aligned with Migrations 01-11.
 */
export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          is_anonymous: boolean;
          last_role_hint: UserRoleHint;
          display_name: string;
          avatar_emoji: string | null;
          legacy_guest_teacher_id: string | null;
          deletion_pending_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          is_anonymous?: boolean;
          last_role_hint?: UserRoleHint;
          display_name?: string;
          avatar_emoji?: string | null;
          legacy_guest_teacher_id?: string | null;
          deletion_pending_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          is_anonymous?: boolean;
          last_role_hint?: UserRoleHint;
          display_name?: string;
          avatar_emoji?: string | null;
          legacy_guest_teacher_id?: string | null;
          deletion_pending_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      quizzes: {
        Row: {
          id: string;
          owner_auth_id: string | null;
          legacy_local_id: string | null;
          title: string;
          description: string;
          subject: string;
          grade_level: GradeLevel;
          game_mode: GameMode;
          default_competition_mode: CompetitionMode;
          status: DatabaseQuizStatus;
          mode_config: Json;
          deleted_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          owner_auth_id?: string | null;
          legacy_local_id?: string | null;
          title: string;
          description?: string;
          subject: string;
          grade_level: GradeLevel;
          game_mode?: GameMode;
          default_competition_mode?: CompetitionMode;
          status?: DatabaseQuizStatus;
          mode_config?: Json;
          deleted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          owner_auth_id?: string | null;
          legacy_local_id?: string | null;
          title?: string;
          description?: string;
          subject?: string;
          grade_level?: GradeLevel;
          game_mode?: GameMode;
          default_competition_mode?: CompetitionMode;
          status?: DatabaseQuizStatus;
          mode_config?: Json;
          deleted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'quizzes_owner_auth_id_fkey';
            columns: ['owner_auth_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      quiz_questions: {
        Row: {
          id: string;
          quiz_id: string;
          order_index: number;
          question_type: QuestionType;
          prompt: string;
          correct_answer: Json;
          explanation: string | null;
          points: number;
          time_limit_seconds: number;
          media_url: string | null;
          metadata: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          quiz_id: string;
          order_index: number;
          question_type?: QuestionType;
          prompt: string;
          correct_answer: Json;
          explanation?: string | null;
          points?: number;
          time_limit_seconds?: number;
          media_url?: string | null;
          metadata?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          quiz_id?: string;
          order_index?: number;
          question_type?: QuestionType;
          prompt?: string;
          correct_answer?: Json;
          explanation?: string | null;
          points?: number;
          time_limit_seconds?: number;
          media_url?: string | null;
          metadata?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'quiz_questions_quiz_id_fkey';
            columns: ['quiz_id'];
            isOneToOne: false;
            referencedRelation: 'quizzes';
            referencedColumns: ['id'];
          },
        ];
      };
      question_options: {
        Row: {
          id: string;
          question_id: string;
          order_index: number;
          label: string;
          is_correct: boolean;
          option_metadata: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          question_id: string;
          order_index: number;
          label: string;
          is_correct?: boolean;
          option_metadata?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          question_id?: string;
          order_index?: number;
          label?: string;
          is_correct?: boolean;
          option_metadata?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'question_options_question_id_fkey';
            columns: ['question_id'];
            isOneToOne: false;
            referencedRelation: 'quiz_questions';
            referencedColumns: ['id'];
          },
        ];
      };
      rooms: {
        Row: {
          id: string;
          room_code: string;
          quiz_id: string;
          host_auth_id: string | null;
          game_mode: GameMode;
          competition_mode: CompetitionMode;
          status: RoomStatus;
          settings: Json;
          is_locked: boolean;
          max_players: number;
          created_at: string;
          updated_at: string;
          closed_at: string | null;
        };
        Insert: {
          id?: string;
          room_code: string;
          quiz_id: string;
          host_auth_id?: string | null;
          game_mode: GameMode;
          competition_mode?: CompetitionMode;
          status?: RoomStatus;
          settings: Json;
          is_locked?: boolean;
          max_players?: number;
          created_at?: string;
          updated_at?: string;
          closed_at?: string | null;
        };
        Update: {
          id?: string;
          room_code?: string;
          quiz_id?: string;
          host_auth_id?: string | null;
          game_mode?: GameMode;
          competition_mode?: CompetitionMode;
          status?: RoomStatus;
          settings?: Json;
          is_locked?: boolean;
          max_players?: number;
          created_at?: string;
          updated_at?: string;
          closed_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'rooms_quiz_id_fkey';
            columns: ['quiz_id'];
            isOneToOne: false;
            referencedRelation: 'quizzes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'rooms_host_auth_id_fkey';
            columns: ['host_auth_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      room_players: {
        Row: {
          id: string;
          room_id: string;
          auth_user_id: string | null;
          nickname: string;
          avatar_emoji: string;
          is_connected: boolean;
          connection_status: PlayerConnectionStatus;
          last_seen_at: string;
          joined_at: string;
          left_at: string | null;
        };
        Insert: {
          id?: string;
          room_id: string;
          auth_user_id?: string | null;
          nickname: string;
          avatar_emoji?: string;
          is_connected?: boolean;
          connection_status?: PlayerConnectionStatus;
          last_seen_at?: string;
          joined_at?: string;
          left_at?: string | null;
        };
        Update: {
          id?: string;
          room_id?: string;
          auth_user_id?: string | null;
          nickname?: string;
          avatar_emoji?: string;
          is_connected?: boolean;
          connection_status?: PlayerConnectionStatus;
          last_seen_at?: string;
          joined_at?: string;
          left_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'room_players_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_players_auth_user_id_fkey';
            columns: ['auth_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      teams: {
        Row: {
          id: string;
          room_id: string;
          name: string;
          color: TeamColor;
          slot_index: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          room_id: string;
          name: string;
          color: TeamColor;
          slot_index: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          room_id?: string;
          name?: string;
          color?: TeamColor;
          slot_index?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'teams_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
        ];
      };
      team_members: {
        Row: {
          id: string;
          team_id: string;
          room_id: string;
          room_player_id: string;
          assigned_at: string;
        };
        Insert: {
          id?: string;
          team_id: string;
          room_id: string;
          room_player_id: string;
          assigned_at?: string;
        };
        Update: {
          id?: string;
          team_id?: string;
          room_id?: string;
          room_player_id?: string;
          assigned_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'team_members_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
        ];
      };
      game_sessions: {
        Row: {
          id: string;
          room_id: string;
          quiz_id: string;
          host_auth_id: string | null;
          game_mode: GameMode;
          competition_mode: CompetitionMode;
          phase: EnginePhase;
          current_question_index: number;
          total_questions: number;
          question_started_at: string | null;
          question_closes_at: string | null;
          config_snapshot: Json;
          started_at: string | null;
          ended_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          room_id: string;
          quiz_id: string;
          host_auth_id?: string | null;
          game_mode: GameMode;
          competition_mode: CompetitionMode;
          phase?: EnginePhase;
          current_question_index?: number;
          total_questions: number;
          question_started_at?: string | null;
          question_closes_at?: string | null;
          config_snapshot: Json;
          started_at?: string | null;
          ended_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          room_id?: string;
          quiz_id?: string;
          host_auth_id?: string | null;
          game_mode?: GameMode;
          competition_mode?: CompetitionMode;
          phase?: EnginePhase;
          current_question_index?: number;
          total_questions?: number;
          question_started_at?: string | null;
          question_closes_at?: string | null;
          config_snapshot?: Json;
          started_at?: string | null;
          ended_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'game_sessions_quiz_id_fkey';
            columns: ['quiz_id'];
            isOneToOne: false;
            referencedRelation: 'quizzes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'game_sessions_host_auth_id_fkey';
            columns: ['host_auth_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      session_questions: {
        Row: {
          id: string;
          session_id: string;
          source_question_id: string | null;
          order_index: number;
          question_type: QuestionType;
          prompt: string;
          public_options: Json;
          points: number;
          time_limit_seconds: number;
          media_url: string | null;
          metadata: Json;
          started_at: string | null;
          closes_at: string | null;
          revealed_at: string | null;
        };
        Insert: {
          id?: string;
          session_id: string;
          source_question_id?: string | null;
          order_index: number;
          question_type: QuestionType;
          prompt: string;
          public_options: Json;
          points: number;
          time_limit_seconds: number;
          media_url?: string | null;
          metadata?: Json;
          started_at?: string | null;
          closes_at?: string | null;
          revealed_at?: string | null;
        };
        Update: {
          id?: string;
          session_id?: string;
          source_question_id?: string | null;
          order_index?: number;
          question_type?: QuestionType;
          prompt?: string;
          public_options?: Json;
          points?: number;
          time_limit_seconds?: number;
          media_url?: string | null;
          metadata?: Json;
          started_at?: string | null;
          closes_at?: string | null;
          revealed_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'session_questions_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'game_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      session_question_keys: {
        Row: {
          session_question_id: string;
          correct_answer: Json;
          explanation: string | null;
        };
        Insert: {
          session_question_id: string;
          correct_answer: Json;
          explanation?: string | null;
        };
        Update: {
          session_question_id?: string;
          correct_answer?: Json;
          explanation?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'session_question_keys_session_question_id_fkey';
            columns: ['session_question_id'];
            isOneToOne: true;
            referencedRelation: 'session_questions';
            referencedColumns: ['id'];
          },
        ];
      };
      player_answers: {
        Row: {
          id: string;
          session_id: string;
          room_id: string;
          session_question_id: string;
          room_player_id: string;
          submitted_answer: Json;
          is_correct: boolean;
          response_time_ms: number;
          submitted_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          room_id: string;
          session_question_id: string;
          room_player_id: string;
          submitted_answer: Json;
          is_correct: boolean;
          response_time_ms: number;
          submitted_at: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          room_id?: string;
          session_question_id?: string;
          room_player_id?: string;
          submitted_answer?: Json;
          is_correct?: boolean;
          response_time_ms?: number;
          submitted_at?: string;
        };
        Relationships: [];
      };
      player_scores: {
        Row: {
          id: string;
          session_id: string;
          room_id: string;
          room_player_id: string;
          total_score: number;
          current_streak: number;
          max_streak: number;
          correct_count: number;
          answered_count: number;
          total_response_time_ms: number;
          updated_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          room_id: string;
          room_player_id: string;
          total_score?: number;
          current_streak?: number;
          max_streak?: number;
          correct_count?: number;
          answered_count?: number;
          total_response_time_ms?: number;
          updated_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          room_id?: string;
          room_player_id?: string;
          total_score?: number;
          current_streak?: number;
          max_streak?: number;
          correct_count?: number;
          answered_count?: number;
          total_response_time_ms?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      score_events: {
        Row: {
          id: string;
          session_id: string;
          room_id: string;
          player_answer_id: string;
          room_player_id: string;
          team_id: string | null;
          session_question_id: string;
          is_correct: boolean;
          base_points: number;
          speed_bonus: number;
          streak_bonus: number;
          total_points_awarded: number;
          response_time_ms: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          room_id: string;
          player_answer_id: string;
          room_player_id: string;
          team_id?: string | null;
          session_question_id: string;
          is_correct: boolean;
          base_points?: number;
          speed_bonus?: number;
          streak_bonus?: number;
          total_points_awarded?: number;
          response_time_ms: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          session_id?: string;
          room_id?: string;
          player_answer_id?: string;
          room_player_id?: string;
          team_id?: string | null;
          session_question_id?: string;
          is_correct?: boolean;
          base_points?: number;
          speed_bonus?: number;
          streak_bonus?: number;
          total_points_awarded?: number;
          response_time_ms?: number;
          created_at?: string;
        };
        Relationships: [];
      };
      room_creation_idempotency: {
        Row: {
          idempotency_key: string;
          actor_auth_id: string;
          request_fingerprint: string;
          room_id: string | null;
          created_at: string;
          expires_at: string;
          retention_until: string;
        };
        Insert: {
          idempotency_key: string;
          actor_auth_id: string;
          request_fingerprint: string;
          room_id?: string | null;
          created_at?: string;
          expires_at: string;
          retention_until: string;
        };
        Update: {
          idempotency_key?: string;
          actor_auth_id?: string;
          request_fingerprint?: string;
          room_id?: string | null;
          created_at?: string;
          expires_at?: string;
          retention_until?: string;
        };
        Relationships: [];
      };
      quiz_assignments: {
        Row: {
          id: string;
          quiz_id: string;
          teacher_auth_id: string | null;
          assignment_code: string;
          title: string;
          status: AssignmentStatus;
          available_from: string;
          due_at: string | null;
          max_attempts: number | null;
          settings: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          quiz_id: string;
          teacher_auth_id?: string | null;
          assignment_code: string;
          title: string;
          status?: AssignmentStatus;
          available_from?: string;
          due_at?: string | null;
          max_attempts?: number | null;
          settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          quiz_id?: string;
          teacher_auth_id?: string | null;
          assignment_code?: string;
          title?: string;
          status?: AssignmentStatus;
          available_from?: string;
          due_at?: string | null;
          max_attempts?: number | null;
          settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'quiz_assignments_quiz_id_fkey';
            columns: ['quiz_id'];
            isOneToOne: false;
            referencedRelation: 'quizzes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'quiz_assignments_teacher_auth_id_fkey';
            columns: ['teacher_auth_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      quiz_assignment_attempts: {
        Row: {
          id: string;
          assignment_id: string;
          student_auth_id: string | null;
          room_id: string;
          session_id: string;
          room_player_id: string;
          attempt_number: number;
          status: SoloAttemptStatus;
          nickname: string;
          started_at: string;
          completed_at: string | null;
        };
        Insert: {
          id?: string;
          assignment_id: string;
          student_auth_id?: string | null;
          room_id: string;
          session_id: string;
          room_player_id: string;
          attempt_number: number;
          status?: SoloAttemptStatus;
          nickname?: string;
          started_at?: string;
          completed_at?: string | null;
        };
        Update: {
          id?: string;
          assignment_id?: string;
          student_auth_id?: string | null;
          room_id?: string;
          session_id?: string;
          room_player_id?: string;
          attempt_number?: number;
          status?: SoloAttemptStatus;
          nickname?: string;
          started_at?: string;
          completed_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'quiz_assignment_attempts_assignment_id_fkey';
            columns: ['assignment_id'];
            isOneToOne: false;
            referencedRelation: 'quiz_assignments';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'quiz_assignment_attempts_student_auth_id_fkey';
            columns: ['student_auth_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'quiz_assignment_attempts_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: true;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'quiz_assignment_attempts_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: true;
            referencedRelation: 'game_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      upsert_my_profile: {
        Args: {
          p_display_name?: string | null;
          p_avatar_emoji?: string | null;
          p_last_role_hint?: UserRoleHint | null;
          p_legacy_guest_teacher_id?: string | null;
        };
        Returns: Json;
      };
      anonymize_and_prepare_account_deletion: {
        Args: {
          p_auth_user_id: string;
        };
        Returns: Json;
      };
      save_quiz: {
        Args: {
          p_payload: Json;
        };
        Returns: Json;
      };
      import_local_quizzes: {
        Args: {
          p_drafts: Json;
        };
        Returns: Json;
      };
      soft_delete_quiz: {
        Args: {
          p_quiz_id: string;
        };
        Returns: Json;
      };
      create_room: {
        Args: {
          p_actor_auth_id: string;
          p_quiz_id: string;
          p_idempotency_key: string;
          p_competition_mode?: CompetitionMode | null;
          p_settings?: Json;
          p_max_players?: number;
          p_team_count?: number;
        };
        Returns: Json;
      };
      prepare_rematch_lobby: {
        Args: {
          p_actor_auth_id: string;
          p_room_id: string;
        };
        Returns: Json;
      };
      join_room_by_code: {
        Args: {
          p_actor_auth_id: string;
          p_room_code: string;
          p_nickname: string;
          p_avatar_emoji?: string;
        };
        Returns: Json;
      };
      kick_room_player: {
        Args: {
          p_actor_auth_id: string;
          p_room_id: string;
          p_room_player_id: string;
        };
        Returns: Json;
      };
      leave_room: {
        Args: {
          p_room_id: string;
        };
        Returns: Json;
      };
      heartbeat_room_player: {
        Args: {
          p_room_id: string;
        };
        Returns: Json;
      };
      assign_team: {
        Args: {
          p_room_id: string;
          p_team_id: string;
          p_target_player_id?: string | null;
        };
        Returns: Json;
      };
      create_quiz_assignment: {
        Args: {
          p_actor_auth_id: string;
          p_quiz_id: string;
          p_title?: string | null;
          p_available_from?: string | null;
          p_due_at?: string | null;
          p_max_attempts?: number | null;
          p_settings?: Json;
        };
        Returns: Json;
      };
      update_assignment_status: {
        Args: {
          p_actor_auth_id: string;
          p_assignment_id: string;
          p_status: AssignmentStatus;
        };
        Returns: Json;
      };
      open_quiz_assignment: {
        Args: {
          p_assignment_code: string;
        };
        Returns: Json;
      };
      start_assignment_attempt: {
        Args: {
          p_actor_auth_id: string;
          p_assignment_id: string;
          p_nickname?: string;
          p_avatar_emoji?: string;
        };
        Returns: Json;
      };
      submit_solo_answer: {
        Args: {
          p_actor_auth_id: string;
          p_attempt_id: string;
          p_session_question_id: string;
          p_submitted_answer: Json;
        };
        Returns: Json;
      };
      advance_solo_question: {
        Args: {
          p_actor_auth_id: string;
          p_attempt_id: string;
          p_expected_index?: number | null;
        };
        Returns: Json;
      };
      complete_solo_attempt: {
        Args: {
          p_actor_auth_id: string;
          p_attempt_id: string;
        };
        Returns: Json;
      };
      get_solo_attempt_state: {
        Args: {
          p_attempt_id: string;
        };
        Returns: Json;
      };
      get_assignment_results: {
        Args: {
          p_assignment_id: string;
        };
        Returns: Json;
      };
    };
    Enums: {
      user_role_hint: UserRoleHint;
      grade_level: GradeLevel;
      game_mode: GameMode;
      competition_mode: CompetitionMode;
      quiz_status: DatabaseQuizStatus;
      question_type: QuestionType;
      room_status: RoomStatus;
      player_connection_status: PlayerConnectionStatus;
      team_color: TeamColor;
      engine_phase: EnginePhase;
      assignment_status: AssignmentStatus;
    };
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
    'Sprint 3C.1 auth bootstrap & profile provisioning via signInAnonymously() + upsert_my_profile().',
  postgresPersistence:
    'Sprint 3C.1 cloud quiz persistence via save_quiz(), import_local_quizzes(), soft_delete_quiz(), and owner RLS SELECT.',
  realtimeSync:
    'Planned (Sprint 4): Room presence, player roster updates, and live classroom phase broadcasts.',
  edgeFunctions:
    'Planned (Sprint 3C.2): Server-only RPC wrappers for assignments, solo attempts, and multiplayer rooms.',
};
