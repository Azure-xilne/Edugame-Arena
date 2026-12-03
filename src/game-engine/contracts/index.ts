export type GameImplementationStatus = 'planned' | 'prototype' | 'playable';

export type GameMode =
  | 'quick-quiz'
  | 'true-false'
  | 'word-scramble'
  | 'fill-the-gap'
  | 'picture-quiz'
  | 'number-sequence'
  | 'memory-match'
  | 'match-it'
  | 'logic-challenge'
  | 'word-search'
  | 'fastest-finger'
  | 'math-rush'
  | 'survival-quiz'
  | 'quiz-racing'
  | 'boss-battle'
  | 'put-in-order'
  | 'map-challenge'
  | 'draw-and-guess'
  | 'word-association'
  | 'mystery-challenge';

export type QuestionType =
  'multiple_choice' | 'true_false' | 'short_answer' | 'sequence' | 'matching' | 'ordering';

export type CompetitionMode = 'individual' | 'team_battle';

export type RoomStatus =
  'draft' | 'waiting' | 'starting' | 'in_progress' | 'between_questions' | 'completed' | 'closed';

/** Matches PostgreSQL enum `public.player_connection_status` (Migration 01). */
export type PlayerConnectionStatus = 'active' | 'reconnecting' | 'disconnected' | 'kicked';

export type GradeLevel = 'elementary' | 'junior_high' | 'senior_high';

export interface QuestionOption {
  id: string;
  label: string;
  isCorrect?: boolean;
}

export interface Question {
  id: string;
  quizId: string;
  orderIndex: number;
  type: QuestionType;
  prompt: string;
  options: QuestionOption[];
  correctAnswer: string | string[];
  explanation?: string;
  points: number;
  timeLimitSeconds: number;
  mediaUrl?: string;
}

export interface GameConfiguration {
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  questionTimeLimitSeconds: number;
  enableSpeedBonus: boolean;
  enableStreakBonus: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  maxTeams: number;
  gradeLevel?: GradeLevel;
}

export interface Team {
  id: string;
  sessionId: string;
  name: string;
  color: 'purple' | 'blue' | 'yellow' | 'coral';
  score: number;
  memberCount: number;
}

export interface Player {
  id: string;
  sessionId: string;
  authUserId?: string;
  nickname: string;
  avatarEmoji?: string;
  teamId?: string;
  score: number;
  streak: number;
  correctCount: number;
  answeredCount: number;
  isConnected: boolean;
  joinedAt: string;
}

export interface GameSession {
  id: string;
  roomCode: string;
  quizId: string;
  hostUserId?: string;
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  status: RoomStatus;
  configuration: GameConfiguration;
  currentQuestionIndex: number;
  totalQuestions: number;
  questionStartedAt?: string;
  createdAt: string;
  endedAt?: string;
}

export interface ScoreEvent {
  id: string;
  sessionId: string;
  playerId: string;
  teamId?: string;
  questionId: string;
  isCorrect: boolean;
  basePoints: number;
  speedBonus: number;
  streakBonus: number;
  totalPointsAwarded: number;
  responseTimeMs: number;
  createdAt: string;
}

export interface PlayerStanding {
  rank: number;
  playerId: string;
  nickname: string;
  teamId?: string;
  totalScore: number;
  correctCount: number;
  totalQuestions: number;
  averageResponseTimeMs: number;
}

export interface TeamStanding {
  rank: number;
  teamId: string;
  teamName: string;
  color: Team['color'];
  totalScore: number;
  memberCount: number;
  averageScore: number;
}

export interface GameResult {
  sessionId: string;
  roomCode: string;
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  completedAt: string;
  playerStandings: PlayerStanding[];
  teamStandings: TeamStanding[];
  totalParticipants: number;
  averageAccuracyPercent: number;
}
