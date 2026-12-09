import {
  getGameCapability,
  isGameModeSoloAssignmentEnabled,
  validateQuestionTypesForGameMode,
} from '../../games';
import type { Quiz } from '../quizzes/types';
import { isUuid } from '../../services/quizzes/supabaseQuizRepository';
import type { CreateQuizAssignmentInput } from '../../services/assignments';
import type { AssignmentSettingsJson, AssignmentStatus } from '../../services/supabase/types';

export type QuizIneligibilityCode =
  | 'local_only_quiz'
  | 'quiz_not_ready'
  | 'unsupported_game_mode'
  | 'quiz_has_no_questions'
  | 'unsupported_question_type';

export type QuizAssignmentEligibility =
  { eligible: true } | { eligible: false; code: QuizIneligibilityCode; reason: string };

export interface AssignmentFormState {
  quizId: string;
  title: string;
  availableFrom: string;
  dueAt: string;
  unlimitedAttempts: boolean;
  maxAttemptsInput: string;
  enforceQuestionTimer: boolean;
  enableSpeedBonus: boolean;
  enableStreakBonus: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
}

export interface AssignmentValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  summaryErrors: string[];
  payload?: CreateQuizAssignmentInput;
}

export function createDefaultAssignmentFormState(preselectedQuizId = ''): AssignmentFormState {
  return {
    quizId: preselectedQuizId,
    title: '',
    availableFrom: '',
    dueAt: '',
    unlimitedAttempts: false,
    maxAttemptsInput: '1',
    enforceQuestionTimer: false,
    enableSpeedBonus: false,
    enableStreakBonus: true,
    shuffleQuestions: false,
    shuffleOptions: false,
  };
}

/**
 * Verifies client-side that a quiz satisfies every Solo V1 precondition (Migration 11 + 12) for
 * assignment creation: authoritative cloud UUID, status = 'ready', solo-enabled gameMode
 * ('quick-quiz' or 'true-false'), >= 1 question, and game-mode-compatible question types.
 */
export function evaluateQuizAssignmentEligibility(quiz: Quiz): QuizAssignmentEligibility {
  if (quiz.persistenceSource === 'local' || !isUuid(quiz.id)) {
    return {
      eligible: false,
      code: 'local_only_quiz',
      reason:
        'Local-only quizzes cannot be assigned. Sync this quiz to your Supabase cloud library first.',
    };
  }

  if (quiz.status !== 'ready') {
    return {
      eligible: false,
      code: 'quiz_not_ready',
      reason:
        'Only Ready quizzes can be assigned. Open this quiz in the editor and save it as Ready.',
    };
  }

  if (!isGameModeSoloAssignmentEnabled(quiz.gameMode)) {
    return {
      eligible: false,
      code: 'unsupported_game_mode',
      reason: 'Solo assignments support Quick Quiz and True or False only in V1.',
    };
  }

  if (!Array.isArray(quiz.questions) || quiz.questions.length < 1) {
    return {
      eligible: false,
      code: 'quiz_has_no_questions',
      reason: 'Quiz must have at least 1 question before creating an assignment.',
    };
  }

  const questionTypeCheck = validateQuestionTypesForGameMode(
    quiz.gameMode,
    quiz.questions.map((q) => q.type),
  );
  if (!questionTypeCheck.valid) {
    return {
      eligible: false,
      code: 'unsupported_question_type',
      reason:
        quiz.gameMode === 'true-false'
          ? 'True or False assignments support True/False questions only.'
          : 'Solo assignments support Multiple Choice and True/False questions only.',
    };
  }

  return { eligible: true };
}

function parseOptionalDateTime(
  raw: string,
  fieldName: string,
): {
  iso: string | null;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { iso: null };
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    return { iso: null, error: `${fieldName} is not a valid date and time.` };
  }
  return { iso: new Date(ms).toISOString() };
}

export function validateAssignmentForm(
  form: AssignmentFormState,
  selectedQuiz: Quiz | null | undefined,
  nowMs: number = Date.now(),
): AssignmentValidationResult {
  const errors: Record<string, string> = {};
  const summaryErrors: string[] = [];

  if (!selectedQuiz) {
    const msg = 'Select an eligible cloud quiz before creating an assignment.';
    errors.quizId = msg;
    summaryErrors.push(msg);
    return { valid: false, errors, summaryErrors };
  }

  const eligibility = evaluateQuizAssignmentEligibility(selectedQuiz);
  if (!eligibility.eligible) {
    errors.quizId = eligibility.reason;
    summaryErrors.push(eligibility.reason);
  }

  const trimmedTitle = form.title.trim();
  if (trimmedTitle.length > 0 && (trimmedTitle.length < 3 || trimmedTitle.length > 120)) {
    const msg = 'Assignment title must be between 3 and 120 characters (or left blank).';
    errors.title = msg;
    summaryErrors.push(msg);
  }

  const avail = parseOptionalDateTime(form.availableFrom, 'Available From');
  if (avail.error) {
    errors.availableFrom = avail.error;
    summaryErrors.push(avail.error);
  }

  const due = parseOptionalDateTime(form.dueAt, 'Due Date');
  if (due.error) {
    errors.dueAt = due.error;
    summaryErrors.push(due.error);
  }

  if (due.iso) {
    const dueMs = Date.parse(due.iso);
    if (avail.iso) {
      if (dueMs <= Date.parse(avail.iso)) {
        const msg = 'Due date must be strictly after Available From.';
        errors.dueAt = msg;
        summaryErrors.push(msg);
      }
    } else if (dueMs <= nowMs) {
      const msg = 'Due date must be in the future when assignment opens immediately.';
      errors.dueAt = msg;
      summaryErrors.push(msg);
    }
  }

  let maxAttempts: number | null = null;
  if (!form.unlimitedAttempts) {
    const rawMax = form.maxAttemptsInput.trim();
    const parsedMax = Number(rawMax);
    if (!rawMax || !Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 50) {
      const msg = 'Maximum attempts must be a whole number between 1 and 50 (or select Unlimited).';
      errors.maxAttempts = msg;
      summaryErrors.push(msg);
    } else {
      maxAttempts = parsedMax;
    }
  }

  if (summaryErrors.length > 0) {
    return { valid: false, errors, summaryErrors };
  }

  const supportsShuffleOptions = getGameCapability(selectedQuiz.gameMode).supportsShuffleOptions;

  const settings: AssignmentSettingsJson = {
    enforceQuestionTimer: Boolean(form.enforceQuestionTimer),
    enableSpeedBonus: Boolean(form.enforceQuestionTimer && form.enableSpeedBonus),
    enableStreakBonus: Boolean(form.enableStreakBonus),
    shuffleQuestions: Boolean(form.shuffleQuestions),
    shuffleOptions: Boolean(supportsShuffleOptions && form.shuffleOptions),
  };

  return {
    valid: true,
    errors: {},
    summaryErrors: [],
    payload: {
      quizId: selectedQuiz.id,
      title: trimmedTitle.length > 0 ? trimmedTitle : null,
      availableFrom: avail.iso,
      dueAt: due.iso,
      maxAttempts,
      settings,
    },
  };
}

export function canTransitionAssignmentStatus(
  current: AssignmentStatus,
  next: AssignmentStatus,
): boolean {
  if (current === next) return false;
  if (current === 'archived') return false;
  return next === 'active' || next === 'closed' || next === 'archived';
}

export interface ClipboardWriter {
  writeText(text: string): Promise<void>;
}

export async function copyTextToClipboard(
  text: string,
  clipboardOverride?: ClipboardWriter | null,
): Promise<{ ok: boolean; message: string }> {
  const writer =
    clipboardOverride !== undefined
      ? clipboardOverride
      : typeof navigator !== 'undefined' && navigator.clipboard
        ? navigator.clipboard
        : null;

  if (!writer || typeof writer.writeText !== 'function') {
    return {
      ok: false,
      message: `Clipboard unavailable in this browser. Copy manually: ${text}`,
    };
  }

  try {
    await writer.writeText(text);
    return {
      ok: true,
      message: `Copied assignment code ${text} to clipboard.`,
    };
  } catch {
    return {
      ok: false,
      message: `Unable to access clipboard. Copy manually: ${text}`,
    };
  }
}
