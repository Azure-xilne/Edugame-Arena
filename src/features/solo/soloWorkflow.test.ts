import type { SupabaseClient } from '@supabase/supabase-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AssignmentService,
  type AdvanceSoloQuestionActiveResult,
  type CompleteSoloAttemptCompletedResult,
  type GetSoloAttemptStateResult,
  type OpenQuizAssignmentResult,
  type StartAssignmentAttemptActiveResult,
  type SubmitSoloAnswerAcceptedResult,
} from '../../services/assignments';
import { resetProfileBootstrapCache } from '../../services/supabase/authBootstrap';
import type { Database } from '../../services/supabase/types';
import { formatAssignmentCodeDisplay, normalizeAssignmentCode } from '../../utils/assignmentCode';
import { AssignmentDiscoveryView } from './AssignmentDiscoveryView';
import { SoloPlayView } from './SoloPlayView';
import { SoloResultsView } from './SoloResultsView';
import {
  applyAdvancedQuestionToViewState,
  applyCompletedAttemptToViewState,
  applySubmittedAnswerToViewState,
  computeServerQuestionCountdown,
  describeAssignmentDiscovery,
  isQuestionTimerEnabled,
  mapAttemptStateRpcToViewState,
  mapStartAttemptResultToViewState,
  validateSoloCodeInput,
} from './soloStateHelpers';

const STUDENT_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ASSIGNMENT_UUID = '22222222-2222-4222-8222-222222222222';
const ATTEMPT_UUID = '33333333-3333-4333-8333-333333333333';
const SESSION_UUID = '66666666-6666-4666-8666-666666666666';
const ROOM_UUID = '77777777-7777-4777-8777-777777777777';
const Q1_UUID = '44444444-4444-4444-8444-444444444441';
const Q2_UUID = '44444444-4444-4444-8444-444444444442';
const OPT_A_UUID = '55555555-5555-4555-8555-555555555551';
const OPT_B_UUID = '55555555-5555-4555-8555-555555555552';

function renderWithRouter(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(MemoryRouter, null, node));
}

function makeOpenAssignment(
  overrides: Partial<OpenQuizAssignmentResult> = {},
): OpenQuizAssignmentResult {
  return {
    assignmentId: ASSIGNMENT_UUID,
    assignmentCode: 'ABCD2345',
    title: 'Solo Fractions Homework',
    status: 'active',
    availableFrom: '2026-12-04T08:00:00.000Z',
    dueAt: '2026-12-10T23:59:00.000Z',
    isExpired: false,
    maxAttempts: 2,
    settings: {
      enforceQuestionTimer: true,
      enableSpeedBonus: true,
      enableStreakBonus: true,
      shuffleQuestions: false,
      shuffleOptions: false,
    },
    quizTitle: 'Fractions Quick Quiz',
    subject: 'Mathematics',
    gradeLevel: 'junior_high',
    questionCount: 2,
    attemptsUsed: 0,
    attemptsRemaining: 2,
    activeAttempt: null,
    latestCompletedAttempt: null,
    canStartNewAttempt: true,
    ...overrides,
  };
}

function makeStartActiveResult(
  overrides: Partial<StartAssignmentAttemptActiveResult> = {},
): StartAssignmentAttemptActiveResult {
  return {
    terminated: false,
    attemptId: ATTEMPT_UUID,
    assignmentId: ASSIGNMENT_UUID,
    sessionId: SESSION_UUID,
    roomId: ROOM_UUID,
    attemptNumber: 1,
    status: 'in_progress',
    resumed: false,
    phase: 'question_active',
    roomStatus: 'in_progress',
    currentQuestionIndex: 0,
    totalQuestions: 2,
    configSnapshot: {
      enforceQuestionTimer: true,
      quizTitle: 'Fractions Quick Quiz',
    },
    question: {
      sessionQuestionId: Q1_UUID,
      questionIndex: 0,
      questionType: 'multiple_choice',
      prompt: 'What is 1/2 + 1/4?',
      publicOptions: [
        { id: OPT_A_UUID, label: '3/4' },
        { id: OPT_B_UUID, label: '2/6' },
      ],
      points: 1000,
      timeLimitSeconds: 20,
      mediaUrl: null,
      startedAt: '2026-12-04T10:00:00.000Z',
      closesAt: '2026-12-04T10:00:20.000Z',
    },
    review: null,
    score: null,
    ...overrides,
  };
}

function makeStudentMockClient(
  handlers: {
    rpc?: (
      fnName: string,
      args?: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
    invoke?: (
      fnName: string,
      options?: { body?: Record<string, unknown> },
    ) => Promise<{ data: unknown; error: unknown }>;
  } = {},
) {
  const rpcSpy = vi.fn(async (fnName: string, args: Record<string, unknown> = {}) => {
    if (fnName === 'upsert_my_profile') {
      return {
        data: {
          id: STUDENT_UUID,
          isAnonymous: true,
          lastRoleHint: 'guest_player',
          displayName: 'Guest',
          avatarEmoji: '🚀',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
        error: null,
      };
    }
    return handlers.rpc ? handlers.rpc(fnName, args) : { data: null, error: null };
  });

  const invokeSpy = vi.fn(
    handlers.invoke ??
      (async () => ({
        data: { data: {} },
        error: null,
      })),
  );

  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: STUDENT_UUID, is_anonymous: true } } },
        error: null,
      }),
      getUser: async () => ({
        data: { user: { id: STUDENT_UUID, is_anonymous: true } },
        error: null,
      }),
      signOut: async () => ({ error: null }),
    },
    rpc: rpcSpy,
    functions: { invoke: invokeSpy },
  } as unknown as SupabaseClient<Database>;

  return { client, rpcSpy, invokeSpy };
}

describe('Student Assignment Discovery & Validation (Sprint 3C.4)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('normalizes 8-char assignment codes and rejects invalid codes before network access', async () => {
    expect(normalizeAssignmentCode(' abcd-2345 ')).toBe('ABCD2345');
    expect(formatAssignmentCodeDisplay('ABCD2345')).toBe('ABCD-2345');
    expect(validateSoloCodeInput(' abcd-2345 ').valid).toBe(true);
    expect(validateSoloCodeInput('ABC').valid).toBe(false);
    expect(validateSoloCodeInput('ABCD0000').valid).toBe(false);

    const { client, rpcSpy } = makeStudentMockClient();
    const service = new AssignmentService({ clientOverride: client });

    await expect(service.openQuizAssignment('BAD')).rejects.toMatchObject({
      category: 'validation_error',
      code: 'invalid_assignment_code',
    });
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('discovers active assignment metadata, hides answer keys, and handles unknown/closed/expired states', async () => {
    const active = makeOpenAssignment();
    const activeDesc = describeAssignmentDiscovery(active, Date.parse('2026-12-04T10:00:00.000Z'));
    expect(activeDesc.availability).toBe('ready_to_start');
    expect(activeDesc.actionKind).toBe('start');

    const closedDesc = describeAssignmentDiscovery(
      makeOpenAssignment({ status: 'closed', canStartNewAttempt: false }),
    );
    expect(closedDesc.availability).toBe('closed');
    expect(closedDesc.actionKind).toBeNull();

    const futureDesc = describeAssignmentDiscovery(
      makeOpenAssignment({
        availableFrom: '2026-12-20T08:00:00.000Z',
        canStartNewAttempt: false,
      }),
      Date.parse('2026-12-04T10:00:00.000Z'),
    );
    expect(futureDesc.availability).toBe('not_open_yet');

    const expiredDesc = describeAssignmentDiscovery(
      makeOpenAssignment({ isExpired: true, canStartNewAttempt: false }),
    );
    expect(expiredDesc.availability).toBe('expired');

    const discoveryHtml = renderWithRouter(
      createElement(AssignmentDiscoveryView, {
        codeInput: 'ABCD2345',
        codeError: null,
        nicknameInput: 'Alya',
        nicknameError: null,
        avatarEmoji: '🚀',
        isOpening: false,
        openError: null,
        discoveredAssignment: active,
        isStarting: false,
        startError: null,
        onChangeCode: () => {},
        onSubmitLookup: () => {},
        onChangeNickname: () => {},
        onChangeAvatar: () => {},
        onStartOrResume: () => {},
        onResetAssignment: () => {},
      }),
    );
    expect(discoveryHtml).toContain('Solo Fractions Homework');
    expect(discoveryHtml).toContain('Attempts remaining: <strong>2</strong>');
    expect(discoveryHtml).toContain('Start Solo Attempt');

    const { client } = makeStudentMockClient({
      rpc: async () => ({
        data: null,
        error: { code: 'P0002', message: 'Assignment not found for code ZZZZ9999.' },
      }),
    });
    const service = new AssignmentService({ clientOverride: client });
    await expect(service.openQuizAssignment('ZZZZ9999')).rejects.toMatchObject({
      category: 'not_found',
    });
  });
});

describe('Solo Gameplay, Resume, Expiry, Timers & Server Review (Sprint 3C.4)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('starts a solo attempt with 1 student (no second player required) and protects against active-phase review leaks', async () => {
    const startPayload = makeStartActiveResult({
      // Simulate defensive sanitization even if extra data were present during question_active
      review: {
        submittedAnswer: OPT_A_UUID,
        isCorrect: true,
        correctAnswer: OPT_A_UUID,
        explanation: 'Secret answer explanation',
        basePoints: 1000,
        speedBonus: 200,
        streakBonus: 0,
        totalPointsAwarded: 1200,
        responseTimeMs: 1500,
        submittedAt: '2026-12-04T10:00:01.000Z',
      },
    });

    const viewState = mapStartAttemptResultToViewState(startPayload);
    expect(viewState.attemptId).toBe(ATTEMPT_UUID);
    expect(viewState.resumed).toBe(false);
    expect(viewState.review).toBeNull();
    expect(viewState.score).toBeNull();

    const activeHtml = renderWithRouter(
      createElement(SoloPlayView, {
        attempt: viewState,
        selectedOptionId: OPT_A_UUID,
        nowMs: Date.parse('2026-12-04T10:00:05.000Z'),
        timerDeadlineHit: false,
        isSubmittingAnswer: false,
        isAdvancing: false,
        isCompleting: false,
        actionError: null,
        onSelectOption: () => {},
        onSubmitAnswer: () => {},
        onAdvanceQuestion: () => {},
        onCompleteAttempt: () => {},
        onRefreshState: () => {},
      }),
    );
    expect(activeHtml).toContain('What is 1/2 + 1/4?');
    expect(activeHtml).toContain('15s');
    expect(activeHtml).not.toContain('Secret answer explanation');

    // Timer disabled check: hides timer when enforceQuestionTimer is false
    const untimedView = {
      ...viewState,
      enforceQuestionTimer: false,
      question: { ...viewState.question!, closesAt: null },
    };
    expect(isQuestionTimerEnabled({ enforceQuestionTimer: false }, untimedView.question)).toBe(
      false,
    );
    const untimedHtml = renderWithRouter(
      createElement(SoloPlayView, {
        attempt: untimedView,
        selectedOptionId: null,
        nowMs: Date.parse('2026-12-04T10:00:05.000Z'),
        timerDeadlineHit: false,
        isSubmittingAnswer: false,
        isAdvancing: false,
        isCompleting: false,
        actionError: null,
        onSelectOption: () => {},
        onSubmitAnswer: () => {},
        onAdvanceQuestion: () => {},
        onCompleteAttempt: () => {},
        onRefreshState: () => {},
      }),
    );
    expect(untimedHtml).not.toContain('15s');
  });

  it('prevents duplicate submit controls, applies server scoring, advances question, and finalizes results', async () => {
    const startState = mapStartAttemptResultToViewState(makeStartActiveResult());

    const submitResponse: SubmitSoloAnswerAcceptedResult = {
      accepted: true,
      terminated: false,
      alreadySubmitted: false,
      attemptId: ATTEMPT_UUID,
      sessionId: SESSION_UUID,
      sessionQuestionId: Q1_UUID,
      questionIndex: 0,
      phase: 'question_review',
      roomStatus: 'between_questions',
      submittedAnswer: OPT_A_UUID,
      isCorrect: true,
      correctAnswer: OPT_A_UUID,
      explanation: '1/2 + 1/4 equals 3/4.',
      basePoints: 1000,
      speedBonus: 350,
      streakBonus: 0,
      totalPointsAwarded: 1350,
      responseTimeMs: 3000,
      submittedAt: '2026-12-04T10:00:03.000Z',
      totalScore: 1350,
      currentStreak: 1,
      maxStreak: 1,
      correctCount: 1,
      answeredCount: 1,
    };

    const afterSubmit = applySubmittedAnswerToViewState(startState, submitResponse);
    expect(afterSubmit.phase).toBe('question_review');
    expect(afterSubmit.score?.totalScore).toBe(1350);
    expect(afterSubmit.review?.explanation).toBe('1/2 + 1/4 equals 3/4.');

    // Submitting lock disables options & submit button
    const lockedHtml = renderWithRouter(
      createElement(SoloPlayView, {
        attempt: startState,
        selectedOptionId: OPT_A_UUID,
        nowMs: Date.parse('2026-12-04T10:00:02.000Z'),
        timerDeadlineHit: false,
        isSubmittingAnswer: true,
        isAdvancing: false,
        isCompleting: false,
        actionError: null,
        onSelectOption: () => {},
        onSubmitAnswer: () => {},
        onAdvanceQuestion: () => {},
        onCompleteAttempt: () => {},
        onRefreshState: () => {},
      }),
    );
    expect(lockedHtml).toContain('Submitting Answer...');

    const advanceResponse: AdvanceSoloQuestionActiveResult = {
      terminated: false,
      attemptId: ATTEMPT_UUID,
      sessionId: SESSION_UUID,
      phase: 'question_active',
      roomStatus: 'in_progress',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      alreadyAdvanced: false,
      question: {
        sessionQuestionId: Q2_UUID,
        questionIndex: 1,
        questionType: 'true_false',
        prompt: 'Is 2/4 equal to 1/2?',
        publicOptions: [
          { id: OPT_A_UUID, label: 'True' },
          { id: OPT_B_UUID, label: 'False' },
        ],
        points: 1000,
        timeLimitSeconds: 20,
        mediaUrl: null,
        startedAt: '2026-12-04T10:00:06.000Z',
        closesAt: '2026-12-04T10:00:26.000Z',
      },
    };

    const afterAdvance = applyAdvancedQuestionToViewState(afterSubmit, advanceResponse);
    expect(afterAdvance.currentQuestionIndex).toBe(1);
    expect(afterAdvance.phase).toBe('question_active');
    expect(afterAdvance.review).toBeNull();
    expect(afterAdvance.question?.sessionQuestionId).toBe(Q2_UUID);

    const completeResponse: CompleteSoloAttemptCompletedResult = {
      terminated: false,
      attemptId: ATTEMPT_UUID,
      assignmentId: ASSIGNMENT_UUID,
      sessionId: SESSION_UUID,
      status: 'completed',
      phase: 'finished',
      roomStatus: 'completed',
      totalScore: 2500,
      correctCount: 2,
      answeredCount: 2,
      totalQuestions: 2,
      maxStreak: 2,
      accuracyPercent: 100,
      averageResponseTimeMs: 2800,
      completedAt: '2026-12-04T10:00:12.000Z',
      alreadyCompleted: false,
    };

    const completed = applyCompletedAttemptToViewState(afterAdvance, completeResponse);
    expect(completed.completion?.totalScore).toBe(2500);
    expect(completed.completion?.accuracyPercent).toBe(100);

    const resultsHtml = renderWithRouter(
      createElement(SoloResultsView, { completion: completed.completion! }),
    );
    expect(resultsHtml).toContain('2,500 pts');
    expect(resultsHtml).toContain('100%');
    expect(resultsHtml).toContain('Return to Arena Home');
  });

  it('recovers in-progress, expired, and completed attempts via get_solo_attempt_state and handles timer expiry', () => {
    const activeRecovery: GetSoloAttemptStateResult = {
      attemptId: ATTEMPT_UUID,
      assignmentId: ASSIGNMENT_UUID,
      assignmentTitle: 'Solo Fractions Homework',
      sessionId: SESSION_UUID,
      attemptNumber: 1,
      status: 'in_progress',
      phase: 'question_active',
      roomStatus: 'in_progress',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      configSnapshot: { enforceQuestionTimer: true, quizTitle: 'Fractions Quick Quiz' },
      startedAt: '2026-12-04T10:00:00.000Z',
      completedAt: null,
      question: makeStartActiveResult().question,
      review: {
        submittedAnswer: OPT_A_UUID,
        isCorrect: true,
        correctAnswer: OPT_A_UUID,
        explanation: 'Should not show in active phase',
        basePoints: 1000,
        speedBonus: 0,
        streakBonus: 0,
        totalPointsAwarded: 1000,
        responseTimeMs: 1000,
        submittedAt: '2026-12-04T10:00:01.000Z',
      },
      score: null,
    };

    const restoredActive = mapAttemptStateRpcToViewState(activeRecovery);
    expect(restoredActive.resumed).toBe(true);
    expect(restoredActive.review).toBeNull();
    expect(restoredActive.completion).toBeNull();

    // Countdown expired beyond 500ms server grace
    const expiredTimer = computeServerQuestionCountdown(
      '2026-12-04T10:00:20.000Z',
      Date.parse('2026-12-04T10:00:21.000Z'),
    );
    expect(expiredTimer.isExpired).toBe(true);

    // Expired attempt recovery
    const expiredView = mapAttemptStateRpcToViewState({
      ...activeRecovery,
      status: 'expired',
      phase: 'finished',
      roomStatus: 'closed',
      completedAt: '2026-12-04T10:05:00.000Z',
      question: null,
      review: null,
      score: null,
    });
    expect(expiredView.completion?.status).toBe('expired');
    const expiredHtml = renderWithRouter(
      createElement(SoloResultsView, { completion: expiredView.completion! }),
    );
    expect(expiredHtml).toContain('Solo Attempt Expired');

    // Completed attempt recovery without inventing accuracyPercent when not returned by RPC
    const completedRecovery = mapAttemptStateRpcToViewState({
      ...activeRecovery,
      status: 'completed',
      phase: 'finished',
      roomStatus: 'completed',
      completedAt: '2026-12-04T10:04:00.000Z',
      question: null,
      review: {
        submittedAnswer: OPT_A_UUID,
        isCorrect: true,
        correctAnswer: OPT_A_UUID,
        explanation: 'Authorized final review.',
        basePoints: 1000,
        speedBonus: 100,
        streakBonus: 100,
        totalPointsAwarded: 1200,
        responseTimeMs: 2500,
        submittedAt: '2026-12-04T10:03:55.000Z',
      },
      score: {
        totalScore: 2200,
        currentStreak: 2,
        maxStreak: 2,
        correctCount: 2,
        answeredCount: 2,
        averageResponseTimeMs: 2500,
      },
    });
    expect(completedRecovery.completion?.accuracyPercent).toBeUndefined();
    const completedHtml = renderWithRouter(
      createElement(SoloResultsView, { completion: completedRecovery.completion! }),
    );
    expect(completedHtml).toContain('2,200 pts');
    expect(completedHtml).toContain('Authorized final review.');
  });

  it('supports network interruption retry safely for advanceSoloQuestion without breaking idempotency', async () => {
    const fetchErr = new Error('Network error');
    fetchErr.name = 'FunctionsFetchError';

    let callNum = 0;
    const { client, invokeSpy } = makeStudentMockClient({
      invoke: async () => {
        callNum += 1;
        if (callNum === 1) {
          return { data: null, error: fetchErr };
        }
        return {
          data: {
            data: {
              terminated: false,
              attemptId: ATTEMPT_UUID,
              sessionId: SESSION_UUID,
              phase: 'question_active',
              roomStatus: 'in_progress',
              currentQuestionIndex: 1,
              totalQuestions: 2,
              alreadyAdvanced: true,
              question: {
                sessionQuestionId: Q2_UUID,
                questionIndex: 1,
                questionType: 'true_false',
                prompt: 'Is 2/4 equal to 1/2?',
                publicOptions: [
                  { id: OPT_A_UUID, label: 'True' },
                  { id: OPT_B_UUID, label: 'False' },
                ],
                points: 1000,
                timeLimitSeconds: 20,
                mediaUrl: null,
                startedAt: '2026-12-04T10:00:06.000Z',
                closesAt: null,
              },
            },
          },
          error: null,
        };
      },
    });

    const service = new AssignmentService({ clientOverride: client });

    // First invocation fails immediately without auto-retry
    await expect(
      service.advanceSoloQuestion({ attemptId: ATTEMPT_UUID, expectedIndex: 0 }),
    ).rejects.toMatchObject({ category: 'network_error' });
    expect(invokeSpy).toHaveBeenCalledTimes(1);

    // Explicit user retry succeeds idempotently with same expectedIndex
    const retryRes = await service.advanceSoloQuestion({
      attemptId: ATTEMPT_UUID,
      expectedIndex: 0,
    });
    expect(retryRes.terminated).toBe(false);
    if (!retryRes.terminated) {
      expect(retryRes.alreadyAdvanced).toBe(true);
      expect(retryRes.currentQuestionIndex).toBe(1);
    }
  });
});
