import type {
  AdvanceSoloQuestionResult,
  CompleteSoloAttemptCompletedResult,
  CompleteSoloAttemptResult,
  GetSoloAttemptStateResult,
  OpenQuizAssignmentResult,
  SoloQuestionReview,
  SoloQuestionSnapshot,
  SoloScoreSummary,
  StartAssignmentAttemptResult,
  SubmitSoloAnswerResult,
} from '../../services/assignments';
import type { GameMode, RoomStatus } from '../../game-engine/contracts';
import { isRegisteredGameMode } from '../../games';
import type { EnginePhase, SoloAttemptStatus } from '../../services/supabase/types';
import { isValidAssignmentCodeFormat, normalizeAssignmentCode } from '../../utils/assignmentCode';

const NICKNAME_REGEX = /^[a-zA-Z0-9 _-]{2,20}$/;

export const SOLO_AVATAR_OPTIONS = ['🚀', '🦊', '🦉', '🐼', '⚡', '🌟'] as const;

export interface SoloEntryValidationResult {
  valid: boolean;
  normalizedCode: string;
  nickname: string;
  errors: {
    code?: string;
    nickname?: string;
  };
}

export type AssignmentDiscoveryAvailability =
  | 'resumable'
  | 'ready_to_start'
  | 'closed'
  | 'not_open_yet'
  | 'expired'
  | 'max_attempts_reached'
  | 'unavailable';

export interface AssignmentDiscoveryDescriptor {
  availability: AssignmentDiscoveryAvailability;
  headline: string;
  description: string;
  actionLabel: string | null;
  actionKind: 'resume' | 'start' | null;
}

export interface SoloCompletionSummary {
  attemptId: string;
  assignmentId: string;
  assignmentTitle?: string;
  status: 'completed' | 'expired';
  totalScore?: number;
  correctCount?: number;
  answeredCount?: number;
  totalQuestions?: number;
  maxStreak?: number;
  accuracyPercent?: number;
  averageResponseTimeMs?: number;
  completedAt: string | null;
  review: SoloQuestionReview | null;
}

export interface ActiveSoloAttemptViewState {
  attemptId: string;
  assignmentId: string;
  assignmentTitle?: string;
  sessionId: string;
  attemptNumber: number;
  status: SoloAttemptStatus;
  resumed: boolean;
  phase: EnginePhase;
  roomStatus: RoomStatus;
  gameMode?: GameMode;
  currentQuestionIndex: number;
  totalQuestions: number;
  enforceQuestionTimer: boolean;
  quizTitle?: string;
  question: SoloQuestionSnapshot | null;
  review: SoloQuestionReview | null;
  score: SoloScoreSummary | null;
  completion: SoloCompletionSummary | null;
}

export function resolveSoloAttemptGameMode(
  configSnapshot?: Record<string, unknown>,
  explicitGameMode?: unknown,
): GameMode {
  if (isRegisteredGameMode(explicitGameMode)) {
    return explicitGameMode;
  }
  if (isRegisteredGameMode(configSnapshot?.gameMode)) {
    return configSnapshot.gameMode;
  }
  return 'quick-quiz';
}

export function validateSoloCodeInput(rawCode: string): {
  valid: boolean;
  normalizedCode: string;
  error?: string;
} {
  const normalizedCode = normalizeAssignmentCode(rawCode);
  if (!isValidAssignmentCodeFormat(normalizedCode)) {
    return {
      valid: false,
      normalizedCode,
      error:
        'Enter the full 8-character assignment code (letters A-Z excluding I/O and digits 2-9).',
    };
  }
  return { valid: true, normalizedCode };
}

export function validateSoloStartNickname(rawNickname: string): {
  valid: boolean;
  nickname: string;
  error?: string;
} {
  const trimmed = rawNickname.trim();
  const effective = trimmed.length === 0 ? 'Student' : trimmed;
  if (!NICKNAME_REGEX.test(effective)) {
    return {
      valid: false,
      nickname: effective,
      error:
        'Nickname must be 2-20 characters using letters, numbers, spaces, hyphens, or underscores.',
    };
  }
  return { valid: true, nickname: effective };
}

export function describeAssignmentDiscovery(
  assignment: OpenQuizAssignmentResult,
  nowMs: number = Date.now(),
): AssignmentDiscoveryDescriptor {
  if (assignment.activeAttempt) {
    return {
      availability: 'resumable',
      headline: `In-Progress Attempt #${assignment.activeAttempt.attemptNumber} Ready to Resume`,
      description:
        'You have an active solo attempt in progress. Resume directly where you left off without starting over.',
      actionLabel: 'Resume Solo Attempt',
      actionKind: 'resume',
    };
  }

  if (assignment.canStartNewAttempt) {
    return {
      availability: 'ready_to_start',
      headline: 'Ready to Start Independently',
      description:
        'No waiting room or extra players required. Start your solo quiz attempt whenever you are ready.',
      actionLabel: 'Start Solo Attempt',
      actionKind: 'start',
    };
  }

  if (assignment.status !== 'active') {
    return {
      availability: 'closed',
      headline: 'Assignment Is Closed',
      description: 'Your teacher closed this assignment, so new solo attempts cannot be started.',
      actionLabel: null,
      actionKind: null,
    };
  }

  const availMs = Date.parse(assignment.availableFrom);
  if (Number.isFinite(availMs) && nowMs < availMs) {
    return {
      availability: 'not_open_yet',
      headline: 'Assignment Not Open Yet',
      description: 'Check back once the scheduled availability window begins.',
      actionLabel: null,
      actionKind: null,
    };
  }

  if (assignment.isExpired) {
    return {
      availability: 'expired',
      headline: 'Assignment Deadline Passed',
      description: 'The due date for this assignment has passed and new attempts are locked.',
      actionLabel: null,
      actionKind: null,
    };
  }

  if (assignment.attemptsRemaining !== null && assignment.attemptsRemaining <= 0) {
    return {
      availability: 'max_attempts_reached',
      headline: 'Maximum Attempts Used',
      description: 'You have used all allowed attempts for this assignment.',
      actionLabel: null,
      actionKind: null,
    };
  }

  return {
    availability: 'unavailable',
    headline: 'Assignment Currently Unavailable',
    description: 'This quiz assignment is not currently accepting new attempts.',
    actionLabel: null,
    actionKind: null,
  };
}

export function isQuestionTimerEnabled(
  configSnapshot: Record<string, unknown> | undefined,
  question: SoloQuestionSnapshot | null,
): boolean {
  return Boolean(configSnapshot?.enforceQuestionTimer === true && question?.closesAt);
}

export function computeServerQuestionCountdown(
  closesAtIso: string | null | undefined,
  nowMs: number = Date.now(),
): {
  hasDeadline: boolean;
  remainingMs: number;
  remainingSecondsCeil: number;
  isExpired: boolean;
} {
  if (!closesAtIso) {
    return {
      hasDeadline: false,
      remainingMs: 0,
      remainingSecondsCeil: 0,
      isExpired: false,
    };
  }

  const closesMs = Date.parse(closesAtIso);
  if (!Number.isFinite(closesMs)) {
    return {
      hasDeadline: false,
      remainingMs: 0,
      remainingSecondsCeil: 0,
      isExpired: false,
    };
  }

  const remainingMs = Math.max(0, closesMs - nowMs);
  return {
    hasDeadline: true,
    remainingMs,
    remainingSecondsCeil: Math.ceil(remainingMs / 1000),
    isExpired: nowMs > closesMs + 500,
  };
}

export function mapStartAttemptResultToViewState(
  res: StartAssignmentAttemptResult,
): ActiveSoloAttemptViewState {
  if (res.terminated) {
    return {
      attemptId: res.attemptId,
      assignmentId: res.assignmentId,
      sessionId: res.sessionId,
      attemptNumber: res.attemptNumber,
      status: 'expired',
      resumed: true,
      phase: res.phase,
      roomStatus: res.roomStatus,
      gameMode: 'quick-quiz',
      currentQuestionIndex: 0,
      totalQuestions: 0,
      enforceQuestionTimer: false,
      question: null,
      review: null,
      score: null,
      completion: {
        attemptId: res.attemptId,
        assignmentId: res.assignmentId,
        status: 'expired',
        completedAt: res.completedAt,
        review: null,
      },
    };
  }

  return {
    attemptId: res.attemptId,
    assignmentId: res.assignmentId,
    sessionId: res.sessionId,
    attemptNumber: res.attemptNumber,
    status: res.status,
    resumed: res.resumed,
    phase: res.phase,
    roomStatus: res.roomStatus,
    gameMode: resolveSoloAttemptGameMode(res.configSnapshot, res.gameMode),
    currentQuestionIndex: res.currentQuestionIndex,
    totalQuestions: res.totalQuestions,
    enforceQuestionTimer: Boolean(res.configSnapshot?.enforceQuestionTimer === true),
    quizTitle:
      typeof res.configSnapshot?.quizTitle === 'string' ? res.configSnapshot.quizTitle : undefined,
    // Strictly preserve server-provided review/score (null during question_active).
    question: res.question,
    review: res.phase === 'question_review' ? res.review : null,
    score: res.phase === 'question_review' ? res.score : null,
    completion: null,
  };
}

export function mapAttemptStateRpcToViewState(
  res: GetSoloAttemptStateResult,
): ActiveSoloAttemptViewState {
  const isCompleted = res.status === 'completed' || res.phase === 'finished';
  const isExpired = res.status === 'expired';
  const allowReviewAndScore =
    res.phase === 'question_review' || res.phase === 'finished' || isCompleted;

  const completion: SoloCompletionSummary | null = isExpired
    ? {
        attemptId: res.attemptId,
        assignmentId: res.assignmentId,
        assignmentTitle: res.assignmentTitle,
        status: 'expired',
        completedAt: res.completedAt,
        review: allowReviewAndScore ? res.review : null,
      }
    : isCompleted
      ? {
          attemptId: res.attemptId,
          assignmentId: res.assignmentId,
          assignmentTitle: res.assignmentTitle,
          status: 'completed',
          totalScore: res.score?.totalScore,
          correctCount: res.score?.correctCount,
          answeredCount: res.score?.answeredCount,
          totalQuestions: res.totalQuestions,
          maxStreak: res.score?.maxStreak,
          averageResponseTimeMs: res.score?.averageResponseTimeMs,
          completedAt: res.completedAt,
          review: allowReviewAndScore ? res.review : null,
        }
      : null;

  return {
    attemptId: res.attemptId,
    assignmentId: res.assignmentId,
    assignmentTitle: res.assignmentTitle,
    sessionId: res.sessionId,
    attemptNumber: res.attemptNumber,
    status: res.status,
    resumed: true,
    phase: res.phase,
    roomStatus: res.roomStatus,
    gameMode: resolveSoloAttemptGameMode(res.configSnapshot, res.gameMode),
    currentQuestionIndex: res.currentQuestionIndex,
    totalQuestions: res.totalQuestions,
    enforceQuestionTimer: Boolean(res.configSnapshot?.enforceQuestionTimer === true),
    quizTitle:
      typeof res.configSnapshot?.quizTitle === 'string' ? res.configSnapshot.quizTitle : undefined,
    question: res.question,
    review: allowReviewAndScore ? res.review : null,
    score: allowReviewAndScore ? res.score : null,
    completion,
  };
}

export function applySubmittedAnswerToViewState(
  prev: ActiveSoloAttemptViewState,
  res: SubmitSoloAnswerResult,
): ActiveSoloAttemptViewState {
  if (res.terminated) {
    return {
      ...prev,
      status: 'expired',
      phase: res.phase,
      roomStatus: res.roomStatus,
      question: null,
      review: null,
      completion: {
        attemptId: res.attemptId,
        assignmentId: res.assignmentId,
        assignmentTitle: prev.assignmentTitle,
        status: 'expired',
        completedAt: res.completedAt,
        review: null,
      },
    };
  }

  return {
    ...prev,
    phase: res.phase,
    roomStatus: res.roomStatus,
    review: {
      submittedAnswer: res.submittedAnswer,
      isCorrect: res.isCorrect,
      correctAnswer: res.correctAnswer,
      explanation: res.explanation,
      basePoints: res.basePoints,
      speedBonus: res.speedBonus,
      streakBonus: res.streakBonus,
      totalPointsAwarded: res.totalPointsAwarded,
      responseTimeMs: res.responseTimeMs,
      submittedAt: res.submittedAt,
    },
    score: {
      totalScore: res.totalScore,
      currentStreak: res.currentStreak,
      maxStreak: res.maxStreak,
      correctCount: res.correctCount,
      answeredCount: res.answeredCount,
      averageResponseTimeMs: prev.score?.averageResponseTimeMs ?? res.responseTimeMs,
    },
  };
}

export function applyAdvancedQuestionToViewState(
  prev: ActiveSoloAttemptViewState,
  res: AdvanceSoloQuestionResult,
): ActiveSoloAttemptViewState {
  if (res.terminated) {
    return {
      ...prev,
      status: 'expired',
      phase: res.phase,
      roomStatus: res.roomStatus,
      question: null,
      review: null,
      completion: {
        attemptId: res.attemptId,
        assignmentId: res.assignmentId,
        assignmentTitle: prev.assignmentTitle,
        status: 'expired',
        completedAt: res.completedAt,
        review: null,
      },
    };
  }

  return {
    ...prev,
    phase: res.phase,
    roomStatus: res.roomStatus,
    gameMode: resolveSoloAttemptGameMode({ gameMode: prev.gameMode }, res.gameMode),
    currentQuestionIndex: res.currentQuestionIndex,
    totalQuestions: res.totalQuestions,
    question: res.question,
    review: null,
  };
}

export function applyCompletedAttemptToViewState(
  prev: ActiveSoloAttemptViewState,
  res: CompleteSoloAttemptResult,
): ActiveSoloAttemptViewState {
  if (res.terminated) {
    return {
      ...prev,
      status: 'expired',
      phase: res.phase,
      roomStatus: res.roomStatus,
      question: null,
      review: null,
      completion: {
        attemptId: res.attemptId,
        assignmentId: res.assignmentId,
        assignmentTitle: prev.assignmentTitle,
        status: 'expired',
        completedAt: res.completedAt,
        review: null,
      },
    };
  }

  const completed = res as CompleteSoloAttemptCompletedResult;
  return {
    ...prev,
    status: 'completed',
    phase: completed.phase,
    roomStatus: completed.roomStatus,
    question: null,
    score: {
      totalScore: completed.totalScore,
      currentStreak: prev.score?.currentStreak ?? 0,
      maxStreak: completed.maxStreak,
      correctCount: completed.correctCount,
      answeredCount: completed.answeredCount,
      averageResponseTimeMs: completed.averageResponseTimeMs,
    },
    completion: {
      attemptId: completed.attemptId,
      assignmentId: completed.assignmentId,
      assignmentTitle: prev.assignmentTitle,
      status: 'completed',
      totalScore: completed.totalScore,
      correctCount: completed.correctCount,
      answeredCount: completed.answeredCount,
      totalQuestions: completed.totalQuestions,
      maxStreak: completed.maxStreak,
      accuracyPercent: completed.accuracyPercent,
      averageResponseTimeMs: completed.averageResponseTimeMs,
      completedAt: completed.completedAt,
      review: prev.review,
    },
  };
}
