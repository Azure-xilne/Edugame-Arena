import type { GameMode, QuestionType, RoomStatus } from '../../game-engine/contracts';
import type {
  AssignmentSettingsJson,
  AssignmentStatus,
  EnginePhase,
  SoloAttemptStatus,
} from '../supabase/types';

export interface CreateQuizAssignmentInput {
  quizId: string;
  title?: string | null;
  availableFrom?: string | null;
  dueAt?: string | null;
  maxAttempts?: number | null;
  settings?: Partial<AssignmentSettingsJson>;
}

export interface UpdateAssignmentStatusInput {
  assignmentId: string;
  status: AssignmentStatus;
}

export interface StartAssignmentAttemptInput {
  assignmentId: string;
  nickname?: string;
  avatarEmoji?: string;
}

export interface SubmitSoloAnswerInput {
  attemptId: string;
  sessionQuestionId: string;
  submittedAnswer: string;
}

export interface AdvanceSoloQuestionInput {
  attemptId: string;
  expectedIndex?: number | null;
}

export interface CompleteSoloAttemptInput {
  attemptId: string;
}

export interface CreateQuizAssignmentResult {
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
  gameMode?: GameMode;
  questionCount: number;
  createdAt: string;
}

export interface UpdateAssignmentStatusResult {
  assignmentId: string;
  assignmentCode: string;
  status: AssignmentStatus;
  updatedAt: string;
}

export interface AssignmentAttemptPreview {
  attemptId: string;
  sessionId: string;
  attemptNumber: number;
  startedAt: string;
}

export interface AssignmentCompletedPreview {
  attemptId: string;
  sessionId: string;
  attemptNumber: number;
  completedAt: string | null;
  totalScore: number;
  correctCount: number;
  answeredCount: number;
}

export interface OpenQuizAssignmentResult {
  assignmentId: string;
  assignmentCode: string;
  title: string;
  status: AssignmentStatus;
  availableFrom: string;
  dueAt: string | null;
  isExpired: boolean;
  maxAttempts: number | null;
  settings: AssignmentSettingsJson;
  gameMode?: GameMode;
  modeConfig?: Record<string, unknown>;
  quizTitle: string;
  subject: string;
  gradeLevel: string;
  questionCount: number;
  attemptsUsed: number;
  attemptsRemaining: number | null;
  activeAttempt: AssignmentAttemptPreview | null;
  latestCompletedAttempt: AssignmentCompletedPreview | null;
  canStartNewAttempt: boolean;
}

export interface SoloQuestionOption {
  id: string;
  label: string;
}

export interface SoloQuestionSnapshot {
  sessionQuestionId: string;
  questionIndex: number;
  questionType: QuestionType;
  prompt: string;
  publicOptions: SoloQuestionOption[];
  points: number;
  timeLimitSeconds: number;
  mediaUrl: string | null;
  metadata?: Record<string, unknown>;
  startedAt: string | null;
  closesAt: string | null;
}

export interface SoloQuestionReview {
  submittedAnswer: string;
  isCorrect: boolean;
  correctAnswer: string;
  explanation: string | null;
  basePoints: number;
  speedBonus: number;
  streakBonus: number;
  totalPointsAwarded: number;
  responseTimeMs: number;
  submittedAt: string;
}

export interface SoloScoreSummary {
  totalScore: number;
  currentStreak: number;
  maxStreak: number;
  correctCount: number;
  answeredCount: number;
  averageResponseTimeMs: number;
}

export interface StartAssignmentAttemptActiveResult {
  terminated: false;
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  roomId: string;
  attemptNumber: number;
  status: SoloAttemptStatus;
  resumed: boolean;
  phase: EnginePhase;
  roomStatus: RoomStatus;
  gameMode?: GameMode;
  modeConfig?: Record<string, unknown>;
  currentQuestionIndex: number;
  totalQuestions: number;
  configSnapshot: Record<string, unknown>;
  question: SoloQuestionSnapshot | null;
  review: SoloQuestionReview | null;
  score: SoloScoreSummary | null;
}

export interface StartAssignmentAttemptTerminatedResult {
  terminated: true;
  reason: 'attempt_terminated';
  status: 'expired';
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  roomId: string;
  attemptNumber: number;
  roomStatus: RoomStatus;
  phase: EnginePhase;
  completedAt: string | null;
}

export type StartAssignmentAttemptResult =
  StartAssignmentAttemptActiveResult | StartAssignmentAttemptTerminatedResult;

export interface SubmitSoloAnswerAcceptedResult {
  accepted: true;
  terminated?: false;
  alreadySubmitted: boolean;
  attemptId: string;
  sessionId: string;
  sessionQuestionId: string;
  questionIndex: number;
  phase: EnginePhase;
  roomStatus: RoomStatus;
  submittedAnswer: string;
  isCorrect: boolean;
  correctAnswer: string;
  explanation: string | null;
  basePoints: number;
  speedBonus: number;
  streakBonus: number;
  totalPointsAwarded: number;
  responseTimeMs: number;
  submittedAt: string;
  totalScore: number;
  currentStreak: number;
  maxStreak: number;
  correctCount: number;
  answeredCount: number;
}

export interface SubmitSoloAnswerTerminatedResult {
  accepted: false;
  terminated: true;
  reason: 'attempt_terminated';
  status: 'expired';
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  sessionQuestionId: string;
  roomStatus: RoomStatus;
  phase: EnginePhase;
  completedAt: string | null;
}

export type SubmitSoloAnswerResult =
  SubmitSoloAnswerAcceptedResult | SubmitSoloAnswerTerminatedResult;

export interface AdvanceSoloQuestionActiveResult {
  terminated: false;
  attemptId: string;
  sessionId: string;
  phase: EnginePhase;
  roomStatus: RoomStatus;
  gameMode?: GameMode;
  modeConfig?: Record<string, unknown>;
  currentQuestionIndex: number;
  totalQuestions: number;
  alreadyAdvanced: boolean;
  question: SoloQuestionSnapshot;
}

export interface AdvanceSoloQuestionTerminatedResult {
  terminated: true;
  reason: 'attempt_terminated';
  status: 'expired';
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  roomStatus: RoomStatus;
  phase: EnginePhase;
  completedAt: string | null;
}

export type AdvanceSoloQuestionResult =
  AdvanceSoloQuestionActiveResult | AdvanceSoloQuestionTerminatedResult;

export interface CompleteSoloAttemptCompletedResult {
  terminated: false;
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  status: 'completed';
  phase: EnginePhase;
  roomStatus: RoomStatus;
  totalScore: number;
  correctCount: number;
  answeredCount: number;
  totalQuestions: number;
  maxStreak: number;
  accuracyPercent: number;
  averageResponseTimeMs: number;
  completedAt: string;
  alreadyCompleted: boolean;
}

export interface CompleteSoloAttemptTerminatedResult {
  terminated: true;
  reason: 'attempt_terminated';
  status: 'expired';
  attemptId: string;
  assignmentId: string;
  sessionId: string;
  roomStatus: RoomStatus;
  phase: EnginePhase;
  completedAt: string | null;
}

export type CompleteSoloAttemptResult =
  CompleteSoloAttemptCompletedResult | CompleteSoloAttemptTerminatedResult;

export interface GetSoloAttemptStateResult {
  attemptId: string;
  assignmentId: string;
  assignmentTitle: string;
  sessionId: string;
  attemptNumber: number;
  status: SoloAttemptStatus;
  phase: EnginePhase;
  roomStatus: RoomStatus;
  gameMode?: GameMode;
  modeConfig?: Record<string, unknown>;
  currentQuestionIndex: number;
  totalQuestions: number;
  configSnapshot: Record<string, unknown>;
  startedAt: string;
  completedAt: string | null;
  question: SoloQuestionSnapshot | null;
  review: SoloQuestionReview | null;
  score: SoloScoreSummary | null;
}

export interface AssignmentAttemptResultRow {
  attemptId: string;
  nickname: string;
  attemptNumber: number;
  status: SoloAttemptStatus;
  phase: EnginePhase;
  currentQuestionIndex: number;
  totalQuestions: number;
  startedAt: string;
  completedAt: string | null;
  totalScore: number | null;
  correctCount: number | null;
  answeredCount: number | null;
  averageResponseTimeMs: number | null;
}

export interface GetAssignmentResultsResult {
  assignmentId: string;
  assignmentCode: string;
  title: string;
  status: AssignmentStatus;
  availableFrom: string;
  dueAt: string | null;
  maxAttempts: number | null;
  totalAttempts: number;
  completedAttempts: number;
  attempts: AssignmentAttemptResultRow[];
}

export interface TeacherAssignmentSummary {
  id: string;
  quizId: string;
  quizTitle: string;
  questionCount: number;
  isSourceQuizDeleted: boolean;
  assignmentCode: string;
  title: string;
  status: AssignmentStatus;
  availableFrom: string;
  dueAt: string | null;
  maxAttempts: number | null;
  settings: AssignmentSettingsJson;
  createdAt: string;
  updatedAt: string;
}
