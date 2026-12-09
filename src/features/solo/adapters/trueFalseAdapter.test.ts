import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type {
  GetSoloAttemptStateResult,
  StartAssignmentAttemptActiveResult,
} from '../../../services/assignments';
import {
  SoloPlayView,
  applyAdvancedQuestionToViewState,
  applyCompletedAttemptToViewState,
  applySubmittedAnswerToViewState,
  mapAttemptStateRpcToViewState,
  mapStartAttemptResultToViewState,
  resolveSoloAttemptGameMode,
  type ActiveSoloAttemptViewState,
} from '../index';
import {
  QuickQuizSoloAdapter,
  TrueFalseSoloAdapter,
  hasSoloGameAdapter,
  resolveSoloGameAdapter,
  resolveTrueFalseOptions,
} from './index';

const ATTEMPT_UUID = '33333333-3333-4333-8333-333333333333';
const ASSIGNMENT_UUID = '22222222-2222-4222-8222-222222222222';
const SESSION_UUID = '66666666-6666-4666-8666-666666666666';
const ROOM_UUID = '77777777-7777-4777-8777-777777777777';
const Q1_UUID = '44444444-4444-4444-8444-444444444441';
const TRUE_OPT_UUID = '55555555-5555-4555-8555-555555555551';
const FALSE_OPT_UUID = '55555555-5555-4555-8555-555555555552';

function renderWithRouter(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(MemoryRouter, null, node));
}

function makeTrueFalseAttempt(
  overrides: Partial<ActiveSoloAttemptViewState> = {},
): ActiveSoloAttemptViewState {
  return {
    attemptId: ATTEMPT_UUID,
    assignmentId: ASSIGNMENT_UUID,
    assignmentTitle: 'Solar System Fact Check',
    sessionId: SESSION_UUID,
    attemptNumber: 1,
    status: 'in_progress',
    resumed: false,
    phase: 'question_active',
    roomStatus: 'in_progress',
    gameMode: 'true-false',
    currentQuestionIndex: 0,
    totalQuestions: 3,
    enforceQuestionTimer: true,
    quizTitle: 'Astronomy Basics',
    question: {
      sessionQuestionId: Q1_UUID,
      questionIndex: 0,
      questionType: 'true_false',
      prompt: 'Venus is the hottest planet in our solar system.',
      publicOptions: [
        { id: TRUE_OPT_UUID, label: 'True' },
        { id: FALSE_OPT_UUID, label: 'False' },
      ],
      points: 1000,
      timeLimitSeconds: 15,
      mediaUrl: null,
      startedAt: '2026-12-05T10:00:00.000Z',
      closesAt: '2026-12-05T10:00:15.000Z',
    },
    review: null,
    score: null,
    completion: null,
    ...overrides,
  };
}

describe('Solo Game Adapter Dispatcher', () => {
  it('routes quick-quiz, undefined, and true-false to their dedicated adapters', () => {
    expect(hasSoloGameAdapter('quick-quiz')).toBe(true);
    expect(hasSoloGameAdapter('true-false')).toBe(true);
    expect(hasSoloGameAdapter('memory-match')).toBe(false);

    expect(resolveSoloGameAdapter('quick-quiz').Component).toBe(QuickQuizSoloAdapter);
    expect(resolveSoloGameAdapter(undefined).Component).toBe(QuickQuizSoloAdapter);
    expect(resolveSoloGameAdapter(null).Component).toBe(QuickQuizSoloAdapter);

    const tfEntry = resolveSoloGameAdapter('true-false');
    expect(tfEntry.gameMode).toBe('true-false');
    expect(tfEntry.isSupported).toBe(true);
    expect(tfEntry.Component).toBe(TrueFalseSoloAdapter);
  });

  it('renders an explicit unsupported notice instead of faking gameplay for unimplemented modes', () => {
    const memoryEntry = resolveSoloGameAdapter('memory-match');
    expect(memoryEntry.isSupported).toBe(false);

    const html = renderWithRouter(
      createElement(SoloPlayView, {
        attempt: makeTrueFalseAttempt({ gameMode: 'memory-match' }),
        selectedOptionId: null,
        nowMs: Date.parse('2026-12-05T10:00:05.000Z'),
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

    expect(html).toContain('Memory Match Solo Adapter Not Implemented Yet');
    expect(html).not.toContain('Venus is the hottest planet');
  });
});

describe('TrueFalseSoloAdapter', () => {
  it('deterministically resolves True and False UUID options regardless of input ordering', () => {
    const reversed = resolveTrueFalseOptions([
      { id: FALSE_OPT_UUID, label: 'False' },
      { id: TRUE_OPT_UUID, label: 'True' },
    ]);
    expect(reversed.trueOption?.id).toBe(TRUE_OPT_UUID);
    expect(reversed.falseOption?.id).toBe(FALSE_OPT_UUID);

    const localized = resolveTrueFalseOptions([
      { id: FALSE_OPT_UUID, label: 'Salah' },
      { id: TRUE_OPT_UUID, label: 'Benar' },
    ]);
    expect(localized.trueOption?.id).toBe(TRUE_OPT_UUID);
    expect(localized.falseOption?.id).toBe(FALSE_OPT_UUID);

    const empty = resolveTrueFalseOptions([]);
    expect(empty.trueOption).toBeNull();
    expect(empty.falseOption).toBeNull();
  });

  it('renders dedicated True or False statement card, binary choices, timer, and hides answer key during active phase', () => {
    const attempt = makeTrueFalseAttempt();

    const html = renderWithRouter(
      createElement(SoloPlayView, {
        attempt,
        selectedOptionId: TRUE_OPT_UUID,
        nowMs: Date.parse('2026-12-05T10:00:05.000Z'),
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

    expect(html).toContain('True or False');
    expect(html).toContain('Statement 1 of 3');
    expect(html).toContain('Solar System Fact Check');
    expect(html).toContain('Venus is the hottest planet in our solar system.');
    expect(html).toContain('Shortcut: T');
    expect(html).toContain('Shortcut: F');
    expect(html).toContain('10s');
    expect(html).toContain('Submit Statement');
    expect(html).not.toContain('Fact Check: Answer');
  });

  it('renders authoritative fact-check review, streak badge, explanation, and completion button on final statement', () => {
    const attempt = makeTrueFalseAttempt({
      currentQuestionIndex: 2,
      totalQuestions: 3,
      phase: 'question_review',
      roomStatus: 'between_questions',
      score: {
        totalScore: 2650,
        currentStreak: 3,
        maxStreak: 3,
        correctCount: 3,
        answeredCount: 3,
        averageResponseTimeMs: 2500,
      },
      review: {
        submittedAnswer: TRUE_OPT_UUID,
        isCorrect: true,
        correctAnswer: TRUE_OPT_UUID,
        explanation: 'Venus has a thick CO2 atmosphere creating a runaway greenhouse effect.',
        basePoints: 1000,
        speedBonus: 250,
        streakBonus: 200,
        totalPointsAwarded: 1450,
        responseTimeMs: 2200,
        submittedAt: '2026-12-05T10:00:02.200Z',
      },
    });

    const html = renderWithRouter(
      createElement(SoloPlayView, {
        attempt,
        selectedOptionId: TRUE_OPT_UUID,
        nowMs: Date.parse('2026-12-05T10:00:03.000Z'),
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

    expect(html).toContain('2,650 pts');
    expect(html).toContain('Streak 3');
    expect(html).toContain('Correct (True)! +1,450 pts');
    expect(html).toContain('Venus has a thick CO2 atmosphere');
    expect(html).toContain('Finish True or False');
  });

  it('locks choice submission on timeout and renders Skip to Next Statement', () => {
    const html = renderWithRouter(
      createElement(SoloPlayView, {
        attempt: makeTrueFalseAttempt(),
        selectedOptionId: TRUE_OPT_UUID,
        nowMs: Date.parse('2026-12-05T10:00:18.000Z'),
        timerDeadlineHit: true,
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

    expect(html).toContain('Time expired for this statement');
    expect(html).toContain('Skip to Next Statement');
    expect(html).not.toContain('Submit Statement');
  });

  it('preserves true-false gameMode through start, submit, advance, F5 resume, and completion state helpers', () => {
    expect(resolveSoloAttemptGameMode(undefined)).toBe('quick-quiz');
    expect(resolveSoloAttemptGameMode({ gameMode: 'true-false' })).toBe('true-false');

    const startPayload: StartAssignmentAttemptActiveResult = {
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
        quizTitle: 'Astronomy Basics',
        gameMode: 'true-false',
      },
      question: makeTrueFalseAttempt().question,
      review: null,
      score: null,
    };

    const started = mapStartAttemptResultToViewState(startPayload);
    expect(started.gameMode).toBe('true-false');

    const afterSubmit = applySubmittedAnswerToViewState(started, {
      accepted: true,
      terminated: false,
      alreadySubmitted: false,
      attemptId: ATTEMPT_UUID,
      sessionId: SESSION_UUID,
      sessionQuestionId: Q1_UUID,
      questionIndex: 0,
      phase: 'question_review',
      roomStatus: 'between_questions',
      submittedAnswer: TRUE_OPT_UUID,
      isCorrect: true,
      correctAnswer: TRUE_OPT_UUID,
      explanation: 'Confirmed true.',
      basePoints: 1000,
      speedBonus: 200,
      streakBonus: 0,
      totalPointsAwarded: 1200,
      responseTimeMs: 2000,
      submittedAt: '2026-12-05T10:00:02.000Z',
      totalScore: 1200,
      currentStreak: 1,
      maxStreak: 1,
      correctCount: 1,
      answeredCount: 1,
    });
    expect(afterSubmit.gameMode).toBe('true-false');

    const afterAdvance = applyAdvancedQuestionToViewState(afterSubmit, {
      terminated: false,
      attemptId: ATTEMPT_UUID,
      sessionId: SESSION_UUID,
      phase: 'question_active',
      roomStatus: 'in_progress',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      alreadyAdvanced: false,
      question: {
        ...makeTrueFalseAttempt().question!,
        questionIndex: 1,
        prompt: 'Mercury has two moons.',
      },
    });
    expect(afterAdvance.gameMode).toBe('true-false');

    const resumeRpc: GetSoloAttemptStateResult = {
      attemptId: ATTEMPT_UUID,
      assignmentId: ASSIGNMENT_UUID,
      assignmentTitle: 'Solar System Fact Check',
      sessionId: SESSION_UUID,
      attemptNumber: 1,
      status: 'in_progress',
      phase: 'question_active',
      roomStatus: 'in_progress',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      configSnapshot: {
        enforceQuestionTimer: true,
        quizTitle: 'Astronomy Basics',
        gameMode: 'true-false',
      },
      startedAt: '2026-12-05T10:00:00.000Z',
      completedAt: null,
      question: afterAdvance.question,
      review: null,
      score: null,
    };
    const resumed = mapAttemptStateRpcToViewState(resumeRpc);
    expect(resumed.gameMode).toBe('true-false');
    expect(resumed.resumed).toBe(true);

    const completed = applyCompletedAttemptToViewState(resumed, {
      terminated: false,
      attemptId: ATTEMPT_UUID,
      assignmentId: ASSIGNMENT_UUID,
      sessionId: SESSION_UUID,
      status: 'completed',
      phase: 'finished',
      roomStatus: 'completed',
      totalScore: 1200,
      correctCount: 1,
      answeredCount: 2,
      totalQuestions: 2,
      maxStreak: 1,
      accuracyPercent: 50,
      averageResponseTimeMs: 2500,
      completedAt: '2026-12-05T10:00:30.000Z',
      alreadyCompleted: false,
    });
    expect(completed.completion?.status).toBe('completed');
    expect(completed.completion?.totalScore).toBe(1200);
  });

  it('resolves top-level Migration 12 gameMode on start, advance, and F5 state restoration even without configSnapshot.gameMode', () => {
    const startWithTopLevelMode = mapStartAttemptResultToViewState({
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
      gameMode: 'true-false',
      currentQuestionIndex: 0,
      totalQuestions: 2,
      configSnapshot: {
        enforceQuestionTimer: false,
        quizTitle: 'Top-Level Mode Quiz',
      },
      question: makeTrueFalseAttempt().question,
      review: null,
      score: null,
    });
    expect(startWithTopLevelMode.gameMode).toBe('true-false');

    const advancedTopLevel = applyAdvancedQuestionToViewState(startWithTopLevelMode, {
      terminated: false,
      attemptId: ATTEMPT_UUID,
      sessionId: SESSION_UUID,
      phase: 'question_active',
      roomStatus: 'in_progress',
      gameMode: 'true-false',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      alreadyAdvanced: false,
      question: {
        ...makeTrueFalseAttempt().question!,
        questionIndex: 1,
        prompt: 'The Moon orbits Mars.',
      },
    });
    expect(advancedTopLevel.gameMode).toBe('true-false');

    const resumedTopLevel = mapAttemptStateRpcToViewState({
      attemptId: ATTEMPT_UUID,
      assignmentId: ASSIGNMENT_UUID,
      assignmentTitle: 'Solar System Fact Check',
      sessionId: SESSION_UUID,
      attemptNumber: 1,
      status: 'in_progress',
      phase: 'question_review',
      roomStatus: 'between_questions',
      gameMode: 'true-false',
      currentQuestionIndex: 1,
      totalQuestions: 2,
      configSnapshot: {
        enforceQuestionTimer: false,
        quizTitle: 'Top-Level Mode Quiz',
      },
      startedAt: '2026-12-05T10:00:00.000Z',
      completedAt: null,
      question: advancedTopLevel.question,
      review: {
        submittedAnswer: TRUE_OPT_UUID,
        isCorrect: false,
        correctAnswer: FALSE_OPT_UUID,
        explanation: 'The Moon orbits Earth, not Mars.',
        basePoints: 0,
        speedBonus: 0,
        streakBonus: 0,
        totalPointsAwarded: 0,
        responseTimeMs: 1800,
        submittedAt: '2026-12-05T10:00:10.000Z',
      },
      score: {
        totalScore: 1000,
        currentStreak: 0,
        maxStreak: 1,
        correctCount: 1,
        answeredCount: 2,
        averageResponseTimeMs: 1800,
      },
    });
    expect(resumedTopLevel.gameMode).toBe('true-false');
    expect(resumedTopLevel.review?.isCorrect).toBe(false);
    expect(resumedTopLevel.review?.explanation).toBe('The Moon orbits Earth, not Mars.');
  });
});
