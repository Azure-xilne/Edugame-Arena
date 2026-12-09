import type { SupabaseClient } from '@supabase/supabase-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuestionType } from '../../game-engine/contracts';
import {
  AssignmentService,
  type CreateQuizAssignmentResult,
  type GetAssignmentResultsResult,
  type TeacherAssignmentSummary,
} from '../../services/assignments';
import { resetProfileBootstrapCache } from '../../services/supabase/authBootstrap';
import type { Database } from '../../services/supabase/types';
import type { Quiz } from '../quizzes/types';
import { AssignmentCreateView } from './AssignmentCreateView';
import { AssignmentDetailView } from './AssignmentDetailView';
import { AssignmentListView } from './AssignmentListView';
import { AssignmentResultsSection } from './AssignmentResultsSection';
import {
  canTransitionAssignmentStatus,
  copyTextToClipboard,
  createDefaultAssignmentFormState,
  evaluateQuizAssignmentEligibility,
  validateAssignmentForm,
} from './assignmentValidation';

const TEACHER_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLOUD_QUIZ_UUID = '11111111-1111-4111-8111-111111111111';
const ASSIGNMENT_UUID = '22222222-2222-4222-8222-222222222222';

function makeQuiz(overrides: Partial<Quiz> = {}): Quiz {
  return {
    id: CLOUD_QUIZ_UUID,
    teacherId: TEACHER_UUID,
    persistenceSource: 'cloud',
    title: 'Quick Math Fractions',
    description: 'Unit 3 check',
    subject: 'Mathematics',
    gradeLevel: 'junior_high',
    gameMode: 'quick-quiz',
    competitionMode: 'individual',
    status: 'ready',
    questions: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        quizId: CLOUD_QUIZ_UUID,
        orderIndex: 0,
        type: 'multiple_choice',
        prompt: 'What is 1/2 + 1/4?',
        options: [
          { id: '44444444-4444-4444-8444-444444444441', label: '3/4', isCorrect: true },
          { id: '44444444-4444-4444-8444-444444444442', label: '2/6', isCorrect: false },
        ],
        correctAnswer: '44444444-4444-4444-8444-444444444441',
        points: 1000,
        timeLimitSeconds: 20,
      },
    ],
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    ...overrides,
  };
}

function makeAssignmentSummary(
  overrides: Partial<TeacherAssignmentSummary> = {},
): TeacherAssignmentSummary {
  return {
    id: ASSIGNMENT_UUID,
    quizId: CLOUD_QUIZ_UUID,
    quizTitle: 'Quick Math Fractions',
    questionCount: 1,
    isSourceQuizDeleted: false,
    assignmentCode: 'ABCD2345',
    title: 'Fractions Homework 1',
    status: 'active',
    availableFrom: '2026-12-04T10:00:00.000Z',
    dueAt: '2026-12-12T10:00:00.000Z',
    maxAttempts: 2,
    settings: {
      enforceQuestionTimer: true,
      enableSpeedBonus: true,
      enableStreakBonus: true,
      shuffleQuestions: false,
      shuffleOptions: false,
    },
    createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    ...overrides,
  };
}

function renderWithRouter(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(MemoryRouter, null, node));
}

describe('Teacher Assignment Eligibility & Form Validation (Sprint 3C.3)', () => {
  it('accepts an eligible ready cloud quick-quiz and builds validated payload', () => {
    const eligibleQuiz = makeQuiz();
    expect(evaluateQuizAssignmentEligibility(eligibleQuiz)).toEqual({ eligible: true });

    const form = {
      ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
      title: 'Period 2 Fractions',
      availableFrom: '2026-12-10T08:00',
      dueAt: '2026-12-15T23:59',
      maxAttemptsInput: '3',
      enforceQuestionTimer: true,
      enableSpeedBonus: true,
      enableStreakBonus: true,
      shuffleQuestions: true,
      shuffleOptions: false,
    };

    const result = validateAssignmentForm(form, eligibleQuiz, Date.parse('2026-12-04T12:00:00Z'));
    expect(result.valid).toBe(true);
    expect(result.payload).toMatchObject({
      quizId: CLOUD_QUIZ_UUID,
      title: 'Period 2 Fractions',
      maxAttempts: 3,
      settings: {
        enforceQuestionTimer: true,
        enableSpeedBonus: true,
        enableStreakBonus: true,
        shuffleQuestions: true,
        shuffleOptions: false,
      },
    });
  });

  it('rejects local-only quizzes, draft quizzes, unsupported game modes, and unsupported question types', () => {
    const localQuizBySource = makeQuiz({ persistenceSource: 'local' });
    expect(evaluateQuizAssignmentEligibility(localQuizBySource)).toMatchObject({
      eligible: false,
      code: 'local_only_quiz',
    });

    const localQuizById = makeQuiz({ id: 'quiz_local_12345' });
    expect(evaluateQuizAssignmentEligibility(localQuizById)).toMatchObject({
      eligible: false,
      code: 'local_only_quiz',
    });

    const draftQuiz = makeQuiz({ status: 'draft' });
    expect(evaluateQuizAssignmentEligibility(draftQuiz)).toMatchObject({
      eligible: false,
      code: 'quiz_not_ready',
    });

    const wrongModeQuiz = makeQuiz({ gameMode: 'math-rush' });
    expect(evaluateQuizAssignmentEligibility(wrongModeQuiz)).toMatchObject({
      eligible: false,
      code: 'unsupported_game_mode',
    });

    const emptyQuestionsQuiz = makeQuiz({ questions: [] });
    expect(evaluateQuizAssignmentEligibility(emptyQuestionsQuiz)).toMatchObject({
      eligible: false,
      code: 'quiz_has_no_questions',
    });

    const unsupportedQuestionQuiz = makeQuiz({
      questions: [
        {
          ...makeQuiz().questions[0],
          type: 'short_answer' as QuestionType,
        },
      ],
    });
    expect(evaluateQuizAssignmentEligibility(unsupportedQuestionQuiz)).toMatchObject({
      eligible: false,
      code: 'unsupported_question_type',
    });

    const trueFalseQuiz = makeQuiz({
      gameMode: 'true-false',
      questions: [
        {
          ...makeQuiz().questions[0],
          type: 'true_false',
          prompt: 'Water boils at 100C at sea level.',
          options: [
            { id: '44444444-4444-4444-8444-444444444441', label: 'True', isCorrect: true },
            { id: '44444444-4444-4444-8444-444444444442', label: 'False', isCorrect: false },
          ],
        },
      ],
    });
    expect(evaluateQuizAssignmentEligibility(trueFalseQuiz)).toEqual({ eligible: true });

    const invalidMixedTrueFalseQuiz = makeQuiz({
      gameMode: 'true-false',
    });
    expect(evaluateQuizAssignmentEligibility(invalidMixedTrueFalseQuiz)).toMatchObject({
      eligible: false,
      code: 'unsupported_question_type',
    });

    const tfForm = {
      ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
      shuffleOptions: true,
    };
    const tfValidated = validateAssignmentForm(
      tfForm,
      trueFalseQuiz,
      Date.parse('2026-12-04T12:00:00Z'),
    );
    expect(tfValidated.valid).toBe(true);
    expect(tfValidated.payload?.settings?.shuffleOptions).toBe(false);
  });

  it('rejects invalid due dates, attempt limits, and reopening archived assignments', () => {
    const quiz = makeQuiz();
    const nowMs = Date.parse('2026-12-04T12:00:00.000Z');

    // Due date before availableFrom
    const badRange = validateAssignmentForm(
      {
        ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
        availableFrom: '2026-12-10T10:00:00.000Z',
        dueAt: '2026-12-09T10:00:00.000Z',
      },
      quiz,
      nowMs,
    );
    expect(badRange.valid).toBe(false);
    expect(badRange.errors.dueAt).toContain('strictly after');

    // Immediate due date in the past
    const pastDue = validateAssignmentForm(
      {
        ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
        dueAt: '2026-12-04T11:00:00.000Z',
      },
      quiz,
      nowMs,
    );
    expect(pastDue.valid).toBe(false);
    expect(pastDue.errors.dueAt).toContain('in the future');

    // Out-of-bounds maxAttempts (0, 51, 1.5)
    for (const invalidAttempts of ['0', '51', '1.5', '-2']) {
      const res = validateAssignmentForm(
        {
          ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
          maxAttemptsInput: invalidAttempts,
        },
        quiz,
        nowMs,
      );
      expect(res.valid).toBe(false);
      expect(res.errors.maxAttempts).toBeDefined();
    }

    // Unlimited allows null maxAttempts cleanly
    const unlimitedRes = validateAssignmentForm(
      {
        ...createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
        unlimitedAttempts: true,
        maxAttemptsInput: '0',
      },
      quiz,
      nowMs,
    );
    expect(unlimitedRes.valid).toBe(true);
    expect(unlimitedRes.payload?.maxAttempts).toBeNull();

    // Archived terminal rule
    expect(canTransitionAssignmentStatus('archived', 'active')).toBe(false);
    expect(canTransitionAssignmentStatus('archived', 'closed')).toBe(false);
    expect(canTransitionAssignmentStatus('active', 'closed')).toBe(true);
    expect(canTransitionAssignmentStatus('active', 'archived')).toBe(true);
    expect(canTransitionAssignmentStatus('closed', 'archived')).toBe(true);
  });

  it('copies assignment codes via clipboard API and falls back cleanly when unavailable', async () => {
    const writeSpy = vi.fn(async () => undefined);
    const okResult = await copyTextToClipboard('ABCD2345', { writeText: writeSpy });
    expect(okResult.ok).toBe(true);
    expect(writeSpy).toHaveBeenCalledWith('ABCD2345');

    const missingResult = await copyTextToClipboard('ABCD2345', null);
    expect(missingResult.ok).toBe(false);
    expect(missingResult.message).toContain('ABCD2345');

    const deniedResult = await copyTextToClipboard('ABCD2345', {
      writeText: async () => {
        throw new Error('Clipboard denied');
      },
    });
    expect(deniedResult.ok).toBe(false);
    expect(deniedResult.message).toContain('Copy manually');
  });
});

describe('Teacher Assignment Service List & Status Errors (Sprint 3C.3)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('loads owner-scoped assignments with quizTitle & questionCount and updates status', async () => {
    const invokeSpy = vi.fn(
      async (fnName: string, options?: { body?: Record<string, unknown> }) => {
        if (fnName === 'update-assignment-status') {
          return {
            data: {
              data: {
                assignmentId: ASSIGNMENT_UUID,
                assignmentCode: 'ABCD2345',
                status: options?.body?.status ?? 'closed',
                updatedAt: '2026-12-04T13:00:00.000Z',
              },
            },
            error: null,
          };
        }
        return { data: { data: {} }, error: null };
      },
    );

    const mockClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: TEACHER_UUID, is_anonymous: true } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: TEACHER_UUID, is_anonymous: true } },
          error: null,
        }),
        signOut: async () => ({ error: null }),
      },
      from: () => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: async () => ({
            data: [
              {
                id: ASSIGNMENT_UUID,
                quiz_id: CLOUD_QUIZ_UUID,
                assignment_code: 'ABCD2345',
                title: 'Fractions Homework 1',
                status: 'active',
                available_from: '2026-12-04T10:00:00.000Z',
                due_at: null,
                max_attempts: 2,
                settings: {
                  enforceQuestionTimer: false,
                  enableSpeedBonus: false,
                  enableStreakBonus: true,
                  shuffleQuestions: false,
                  shuffleOptions: false,
                },
                created_at: '2026-12-04T10:00:00.000Z',
                updated_at: '2026-12-04T10:00:00.000Z',
                quizzes: {
                  id: CLOUD_QUIZ_UUID,
                  title: 'Quick Math Fractions',
                  deleted_at: null,
                  quiz_questions: [{ id: 'q1' }, { id: 'q2' }],
                },
              },
            ],
            error: null,
          }),
        };
        return chain;
      },
      functions: { invoke: invokeSpy },
      rpc: async () => ({
        data: {
          id: TEACHER_UUID,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
        error: null,
      }),
    } as unknown as SupabaseClient<Database>;

    const service = new AssignmentService({ clientOverride: mockClient });
    const list = await service.listTeacherAssignments();

    expect(list).toHaveLength(1);
    expect(list[0].quizTitle).toBe('Quick Math Fractions');
    expect(list[0].questionCount).toBe(2);
    expect(list[0].assignmentCode).toBe('ABCD2345');

    const closed = await service.updateAssignmentStatus({
      assignmentId: ASSIGNMENT_UUID,
      status: 'closed',
    });
    expect(closed.status).toBe('closed');
    expect(invokeSpy).toHaveBeenCalledWith('update-assignment-status', {
      body: { assignmentId: ASSIGNMENT_UUID, status: 'closed' },
    });
  });

  it('surfaces authorization and network errors cleanly on status updates', async () => {
    const authErrClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: TEACHER_UUID, is_anonymous: true } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: TEACHER_UUID, is_anonymous: true } },
          error: null,
        }),
        signOut: async () => ({ error: null }),
      },
      functions: {
        invoke: async () => ({
          data: null,
          error: {
            name: 'FunctionsHttpError',
            message: 'Forbidden',
            context: new Response(
              JSON.stringify({
                error: {
                  code: 'not_assignment_owner',
                  message: 'You are not authorized to modify this assignment.',
                },
              }),
              { status: 403, headers: { 'content-type': 'application/json' } },
            ),
          },
        }),
      },
      rpc: async () => ({
        data: {
          id: TEACHER_UUID,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
        error: null,
      }),
    } as unknown as SupabaseClient<Database>;

    const service = new AssignmentService({ clientOverride: authErrClient });
    await expect(
      service.updateAssignmentStatus({ assignmentId: ASSIGNMENT_UUID, status: 'closed' }),
    ).rejects.toMatchObject({
      category: 'forbidden',
      code: 'not_assignment_owner',
    });
  });
});

describe('Teacher Assignment UI Views (Loading, Empty, Error, Success & Archived States)', () => {
  it('renders AssignmentListView loading, empty, error with retry, and archived states cleanly', () => {
    const loadingHtml = renderWithRouter(
      createElement(AssignmentListView, {
        isLoading: true,
        loadError: null,
        assignments: [],
        statusFilter: 'all',
        copiedAssignmentId: null,
        busyAssignmentId: null,
        pendingArchiveId: null,
        actionFeedback: null,
        onChangeStatusFilter: () => {},
        onRetry: () => {},
        onCopyCode: () => {},
        onCloseAssignment: () => {},
        onRequestArchive: () => {},
        onCancelArchive: () => {},
        onConfirmArchive: () => {},
      }),
    );
    expect(loadingHtml).toContain('Loading Teacher Assignments');

    const emptyHtml = renderWithRouter(
      createElement(AssignmentListView, {
        isLoading: false,
        loadError: null,
        assignments: [],
        statusFilter: 'all',
        copiedAssignmentId: null,
        busyAssignmentId: null,
        pendingArchiveId: null,
        actionFeedback: null,
        onChangeStatusFilter: () => {},
        onRetry: () => {},
        onCopyCode: () => {},
        onCloseAssignment: () => {},
        onRequestArchive: () => {},
        onCancelArchive: () => {},
        onConfirmArchive: () => {},
      }),
    );
    expect(emptyHtml).toContain('No Assignments Created Yet');
    expect(emptyHtml).toContain('Create Your First Assignment');

    const errorHtml = renderWithRouter(
      createElement(AssignmentListView, {
        isLoading: false,
        loadError: 'Supabase Anonymous Auth is disabled.',
        requiredDashboardAction: 'Enable Allow anonymous sign-ins.',
        assignments: [],
        statusFilter: 'all',
        copiedAssignmentId: null,
        busyAssignmentId: null,
        pendingArchiveId: null,
        actionFeedback: null,
        onChangeStatusFilter: () => {},
        onRetry: () => {},
        onCopyCode: () => {},
        onCloseAssignment: () => {},
        onRequestArchive: () => {},
        onCancelArchive: () => {},
        onConfirmArchive: () => {},
      }),
    );
    expect(errorHtml).toContain('Unable to Load Assignments');
    expect(errorHtml).toContain('Enable Allow anonymous sign-ins.');
    expect(errorHtml).toContain('Retry');

    const archivedHtml = renderWithRouter(
      createElement(AssignmentListView, {
        isLoading: false,
        loadError: null,
        assignments: [makeAssignmentSummary({ status: 'archived' })],
        statusFilter: 'all',
        copiedAssignmentId: null,
        busyAssignmentId: null,
        pendingArchiveId: null,
        actionFeedback: null,
        onChangeStatusFilter: () => {},
        onRetry: () => {},
        onCopyCode: () => {},
        onCloseAssignment: () => {},
        onRequestArchive: () => {},
        onCancelArchive: () => {},
        onConfirmArchive: () => {},
      }),
    );
    expect(archivedHtml).toContain('ABCD2345');
    expect(archivedHtml).toContain('Archived');
    expect(archivedHtml).toContain('Cannot reopen');
  });

  it('renders AssignmentCreateView local-only block and generated 8-char code success card', () => {
    const localBlockedHtml = renderWithRouter(
      createElement(AssignmentCreateView, {
        isLoading: false,
        libraryState: {
          syncState: 'local_fallback_anon_disabled',
          isCloudActive: false,
          quizzes: [makeQuiz({ persistenceSource: 'local', id: 'quiz_local_only' })],
          cloudQuizzesCount: 0,
          localOnlyQuizzesCount: 1,
          localDiagnostics: {
            quizzes: [],
            recoveredFromCorruption: false,
            droppedCorruptedEntries: 0,
          },
          statusTitle: 'Cloud Sync Blocked',
          statusMessage: 'Anonymous Sign-Ins are disabled.',
          requiredDashboardAction: 'Enable Allow anonymous sign-ins.',
        },
        form: createDefaultAssignmentFormState(''),
        preselectedIneligibleReason:
          'Local-only quizzes cannot be assigned. Sync this quiz to your Supabase cloud library first.',
        fieldErrors: {},
        summaryErrors: [],
        submitError: null,
        isSubmitting: false,
        createdAssignment: null,
        copiedCode: false,
        copyMessage: null,
        onRetrySync: () => {},
        onChangeForm: () => {},
        onSubmit: () => {},
        onCopyCode: () => {},
        onCreateAnother: () => {},
      }),
    );
    expect(localBlockedHtml).toContain('Local-only quizzes cannot be assigned');
    expect(localBlockedHtml).toContain('Unavailable Quizzes');

    const quarantineHtml = renderWithRouter(
      createElement(AssignmentCreateView, {
        isLoading: false,
        libraryState: {
          syncState: 'cloud_synced',
          isCloudActive: true,
          authUserId: TEACHER_UUID,
          quizzes: [],
          quarantinedDrafts: [
            makeQuiz({
              id: 'quiz_matematika_dasar',
              title: 'matematika dasar',
              persistenceSource: 'local',
              ownershipStatus: 'unverified_local_recovery',
            }),
          ],
          cloudQuizzesCount: 0,
          localOnlyQuizzesCount: 0,
          localDiagnostics: {
            quizzes: [],
            recoveredFromCorruption: false,
            droppedCorruptedEntries: 0,
          },
          statusTitle: 'Supabase Cloud Sync Active',
          statusMessage: '1 unverified local draft waiting in Quarantine.',
        },
        form: createDefaultAssignmentFormState(''),
        fieldErrors: {},
        summaryErrors: [],
        submitError: null,
        isSubmitting: false,
        createdAssignment: null,
        copiedCode: false,
        copyMessage: null,
        onConfirmImportQuarantined: async () => {},
        onRetrySync: () => {},
        onChangeForm: () => {},
        onSubmit: () => {},
        onCopyCode: () => {},
        onCreateAnother: () => {},
      }),
    );
    expect(quarantineHtml).toContain('Quarantined Local Drafts (1)');
    expect(quarantineHtml).toContain('matematika dasar');
    expect(quarantineHtml).toContain('Confirm &amp; Import Selected');

    const createdResult: CreateQuizAssignmentResult = {
      assignmentId: ASSIGNMENT_UUID,
      assignmentCode: 'XYZ92345',
      quizId: CLOUD_QUIZ_UUID,
      teacherAuthId: TEACHER_UUID,
      title: 'Period 2 Fractions',
      status: 'active',
      availableFrom: '2026-12-04T10:00:00.000Z',
      dueAt: null,
      maxAttempts: 1,
      settings: {
        enforceQuestionTimer: false,
        enableSpeedBonus: false,
        enableStreakBonus: true,
        shuffleQuestions: false,
        shuffleOptions: false,
      },
      questionCount: 1,
      createdAt: '2026-12-04T10:00:00.000Z',
    };

    const successHtml = renderWithRouter(
      createElement(AssignmentCreateView, {
        isLoading: false,
        libraryState: null,
        form: createDefaultAssignmentFormState(CLOUD_QUIZ_UUID),
        fieldErrors: {},
        summaryErrors: [],
        submitError: null,
        isSubmitting: false,
        createdAssignment: createdResult,
        copiedCode: false,
        copyMessage: null,
        onRetrySync: () => {},
        onChangeForm: () => {},
        onSubmit: () => {},
        onCopyCode: () => {},
        onCreateAnother: () => {},
      }),
    );
    expect(successHtml).toContain('Generated Assignment Code');
    expect(successHtml).toContain('XYZ92345');
    expect(successHtml).toContain('Period 2 Fractions');
  });

  it('renders AssignmentDetailView metadata and real Student Results states (loading, empty, error, populated)', () => {
    const sampleResults: GetAssignmentResultsResult = {
      assignmentId: ASSIGNMENT_UUID,
      assignmentCode: 'ABCD2345',
      title: 'Fractions Homework 1',
      status: 'active',
      availableFrom: '2026-12-04T10:00:00.000Z',
      dueAt: '2026-12-10T23:59:00.000Z',
      maxAttempts: 2,
      totalAttempts: 3,
      completedAttempts: 1,
      attempts: [
        {
          attemptId: '44444444-4444-4444-8444-444444444444',
          nickname: 'Siti',
          attemptNumber: 1,
          status: 'completed',
          phase: 'finished',
          currentQuestionIndex: 4,
          totalQuestions: 5,
          startedAt: '2026-12-04T10:05:00.000Z',
          completedAt: '2026-12-04T10:09:30.000Z',
          totalScore: 2450,
          correctCount: 4,
          answeredCount: 5,
          averageResponseTimeMs: 1850,
        },
        {
          attemptId: '55555555-5555-4555-8555-555555555555',
          nickname: 'Budi',
          attemptNumber: 1,
          status: 'in_progress',
          phase: 'question_active',
          currentQuestionIndex: 1,
          totalQuestions: 5,
          startedAt: '2026-12-04T10:12:00.000Z',
          completedAt: null,
          totalScore: null,
          correctCount: null,
          answeredCount: null,
          averageResponseTimeMs: null,
        },
        {
          attemptId: '66666666-6666-4666-8666-666666666666',
          nickname: 'Alya',
          attemptNumber: 1,
          status: 'expired',
          phase: 'question_active',
          currentQuestionIndex: 2,
          totalQuestions: 5,
          startedAt: '2026-12-04T10:01:00.000Z',
          completedAt: null,
          totalScore: null,
          correctCount: null,
          answeredCount: null,
          averageResponseTimeMs: null,
        },
      ],
    };

    const populatedHtml = renderWithRouter(
      createElement(AssignmentDetailView, {
        isLoading: false,
        loadError: null,
        assignment: makeAssignmentSummary(),
        resultsOverview: sampleResults,
        isLoadingResults: false,
        resultsError: null,
        copiedCode: false,
        copyMessage: null,
        isMutatingStatus: false,
        confirmingArchive: false,
        actionFeedback: null,
        onRetry: () => {},
        onRetryResults: () => {},
        onCopyCode: () => {},
        onCloseAssignment: () => {},
        onRequestArchive: () => {},
        onCancelArchive: () => {},
        onConfirmArchive: () => {},
      }),
    );

    expect(populatedHtml).toContain('Fractions Homework 1');
    expect(populatedHtml).toContain('ABCD2345');
    expect(populatedHtml).not.toContain('Results will be available in the next phase');
    expect(populatedHtml).toContain('3 total');
    expect(populatedHtml).toContain('1 completed');
    expect(populatedHtml).toContain('Siti');
    expect(populatedHtml).toContain('2,450');
    expect(populatedHtml).toContain('4 / 5 correct');
    expect(populatedHtml).toContain('5 answered');
    expect(populatedHtml).toContain('1,850 ms');
    expect(populatedHtml).toContain('Budi');
    expect(populatedHtml).toContain('Question 2 of 5');
    expect(populatedHtml).toContain('Pending review');
    expect(populatedHtml).toContain('Hidden until review');
    expect(populatedHtml).toContain('Alya');
    expect(populatedHtml).toContain('Expired');
    expect(populatedHtml).not.toContain('Podium');

    const loadingHtml = renderWithRouter(
      createElement(AssignmentResultsSection, {
        assignmentCode: 'ABCD2345',
        resultsOverview: null,
        isLoadingResults: true,
        resultsError: null,
        onRetryResults: () => {},
      }),
    );
    expect(loadingHtml).toContain('Loading Student Results');

    const errorHtml = renderWithRouter(
      createElement(AssignmentResultsSection, {
        assignmentCode: 'ABCD2345',
        resultsOverview: null,
        isLoadingResults: false,
        resultsError: 'You are not authorized to view results for this assignment.',
        onRetryResults: () => {},
      }),
    );
    expect(errorHtml).toContain('Unable to Load Student Results');
    expect(errorHtml).toContain('Retry Results');

    const emptyHtml = renderWithRouter(
      createElement(AssignmentResultsSection, {
        assignmentCode: 'ABCD2345',
        resultsOverview: {
          ...sampleResults,
          totalAttempts: 0,
          completedAttempts: 0,
          attempts: [],
        },
        isLoadingResults: false,
        resultsError: null,
        onRetryResults: () => {},
      }),
    );
    expect(emptyHtml).toContain('No Student Attempts Yet');
    expect(emptyHtml).toContain('ABCD-2345');
  });

  it('calls get_assignment_results with p_assignment_id and enforces teacher ownership errors', async () => {
    const rpcMock = vi.fn(async (fnName: string, params?: Record<string, unknown>) => {
      if (fnName === 'upsert_my_profile') {
        return {
          data: {
            id: TEACHER_UUID,
            isAnonymous: true,
            lastRoleHint: 'guest_teacher',
            displayName: 'Guest Teacher',
            avatarEmoji: '🎓',
            legacyGuestTeacherId: null,
            deletionPendingAt: null,
            createdAt: '2026-12-04T10:00:00.000Z',
            updatedAt: '2026-12-04T10:00:00.000Z',
          },
          error: null,
        };
      }
      if (fnName === 'get_assignment_results') {
        expect(params).toEqual({ p_assignment_id: ASSIGNMENT_UUID });
        return {
          data: {
            assignmentId: ASSIGNMENT_UUID,
            assignmentCode: 'ABCD2345',
            title: 'Fractions Homework 1',
            status: 'active',
            availableFrom: '2026-12-04T10:00:00.000Z',
            dueAt: null,
            maxAttempts: 1,
            totalAttempts: 1,
            completedAttempts: 0,
            attempts: [
              {
                attemptId: '77777777-7777-4777-8777-777777777777',
                nickname: 'Rafi',
                attemptNumber: 1,
                status: 'in_progress',
                phase: 'question_active',
                currentQuestionIndex: 0,
                totalQuestions: 3,
                startedAt: '2026-12-04T10:20:00.000Z',
                completedAt: null,
                totalScore: null,
                correctCount: null,
                answeredCount: null,
                averageResponseTimeMs: null,
              },
            ],
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC: ${fnName}`);
    });

    const okClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: TEACHER_UUID, is_anonymous: true } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: TEACHER_UUID, is_anonymous: true } },
          error: null,
        }),
        signOut: async () => ({ error: null }),
      },
      rpc: rpcMock,
    } as unknown as SupabaseClient<Database>;

    const service = new AssignmentService({ clientOverride: okClient });
    const result = await service.getAssignmentResults(ASSIGNMENT_UUID);
    expect(result.assignmentId).toBe(ASSIGNMENT_UUID);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.totalScore).toBeNull();
    expect(result.attempts[0]?.correctCount).toBeNull();

    const unauthorizedClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: TEACHER_UUID, is_anonymous: true } } },
          error: null,
        }),
        getUser: async () => ({
          data: { user: { id: TEACHER_UUID, is_anonymous: true } },
          error: null,
        }),
        signOut: async () => ({ error: null }),
      },
      rpc: async (fnName: string) => {
        if (fnName === 'upsert_my_profile') {
          return {
            data: {
              id: TEACHER_UUID,
              isAnonymous: true,
              lastRoleHint: 'guest_teacher',
              displayName: 'Guest Teacher',
              avatarEmoji: '🎓',
              legacyGuestTeacherId: null,
              deletionPendingAt: null,
              createdAt: '2026-12-04T10:00:00.000Z',
              updatedAt: '2026-12-04T10:00:00.000Z',
            },
            error: null,
          };
        }
        return {
          data: null,
          error: {
            code: '42501',
            message: 'not_assignment_owner',
          },
        };
      },
    } as unknown as SupabaseClient<Database>;

    const unauthorizedService = new AssignmentService({ clientOverride: unauthorizedClient });
    await expect(unauthorizedService.getAssignmentResults(ASSIGNMENT_UUID)).rejects.toMatchObject({
      category: 'forbidden',
    });
  });
});
