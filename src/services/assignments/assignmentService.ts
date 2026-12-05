import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserRole } from '../../types';
import { isValidAssignmentCodeFormat, normalizeAssignmentCode } from '../../utils/assignmentCode';
import {
  bootstrapSupabaseProfile,
  getSupabaseClient,
  type ProfileBootstrapResult,
} from '../supabase';
import type { AssignmentStatus, Database } from '../supabase/types';
import type {
  AdvanceSoloQuestionInput,
  AdvanceSoloQuestionResult,
  CompleteSoloAttemptInput,
  CompleteSoloAttemptResult,
  CreateQuizAssignmentInput,
  CreateQuizAssignmentResult,
  GetAssignmentResultsResult,
  GetSoloAttemptStateResult,
  OpenQuizAssignmentResult,
  StartAssignmentAttemptInput,
  StartAssignmentAttemptResult,
  SubmitSoloAnswerInput,
  SubmitSoloAnswerResult,
  TeacherAssignmentSummary,
  UpdateAssignmentStatusInput,
  UpdateAssignmentStatusResult,
} from './types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NICKNAME_REGEX = /^[a-zA-Z0-9 _-]{2,20}$/;
const ASSIGNMENT_STATUS_VALUES = new Set<AssignmentStatus>(['active', 'closed', 'archived']);

export const EDGE_FUNCTION_NAMES = {
  createQuizAssignment: 'create-quiz-assignment',
  updateAssignmentStatus: 'update-assignment-status',
  startAssignmentAttempt: 'start-assignment-attempt',
  submitSoloAnswer: 'submit-solo-answer',
  advanceSoloQuestion: 'advance-solo-question',
  completeSoloAttempt: 'complete-solo-attempt',
} as const;

export type AssignmentErrorCategory =
  | 'unconfigured'
  | 'disabled_in_dashboard'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation_error'
  | 'network_error'
  | 'profile_bootstrap_failed'
  | 'session_expired'
  | 'identity_mismatch'
  | 'server_error';

export class AssignmentServiceError extends Error {
  readonly category: AssignmentErrorCategory;
  readonly code: string;
  readonly httpStatus?: number;
  readonly requiredDashboardAction?: string;

  constructor(
    category: AssignmentErrorCategory,
    code: string,
    message: string,
    options?: {
      httpStatus?: number;
      requiredDashboardAction?: string;
    },
  ) {
    super(message);
    this.name = 'AssignmentServiceError';
    this.category = category;
    this.code = code;
    this.httpStatus = options?.httpStatus;
    this.requiredDashboardAction = options?.requiredDashboardAction;
  }
}

function assertUuid(value: string, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!UUID_REGEX.test(trimmed)) {
    throw new AssignmentServiceError(
      'validation_error',
      'invalid_uuid',
      `Invalid UUID for "${fieldName}".`,
      { httpStatus: 400 },
    );
  }
  return trimmed;
}

function assertValidStatus(status: AssignmentStatus): AssignmentStatus {
  if (!ASSIGNMENT_STATUS_VALUES.has(status)) {
    throw new AssignmentServiceError(
      'validation_error',
      'invalid_assignment_status',
      'Assignment status must be active, closed, or archived.',
      { httpStatus: 400 },
    );
  }
  return status;
}

function isNetworkFailureMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('timeout')
  );
}

function classifyHttpStatus(status: number, code?: string): AssignmentErrorCategory {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422) return 'validation_error';
  if (code === 'network_error') return 'network_error';
  return 'server_error';
}

function mapBootstrapFailure(bootstrap: ProfileBootstrapResult): AssignmentServiceError {
  switch (bootstrap.status) {
    case 'unconfigured':
      return new AssignmentServiceError('unconfigured', 'unconfigured', bootstrap.message);
    case 'disabled_in_dashboard':
      return new AssignmentServiceError(
        'disabled_in_dashboard',
        'anonymous_provider_disabled',
        bootstrap.message,
        { requiredDashboardAction: bootstrap.requiredDashboardAction },
      );
    case 'session_expired':
      return new AssignmentServiceError('session_expired', 'session_expired', bootstrap.message, {
        httpStatus: 401,
      });
    case 'identity_mismatch':
      return new AssignmentServiceError(
        'identity_mismatch',
        'identity_mismatch',
        bootstrap.message,
        {
          httpStatus: 403,
        },
      );
    case 'network_error':
      return new AssignmentServiceError('network_error', 'network_error', bootstrap.message);
    default:
      return new AssignmentServiceError(
        'profile_bootstrap_failed',
        bootstrap.errorCode ?? 'profile_bootstrap_failed',
        bootstrap.message,
      );
  }
}

async function parseEdgeError(error: unknown): Promise<AssignmentServiceError> {
  if (error && typeof error === 'object') {
    const errObj = error as {
      name?: string;
      message?: string;
      context?: unknown;
      status?: number;
    };

    if (
      errObj.name === 'FunctionsFetchError' ||
      errObj.name === 'FunctionsRelayError' ||
      isNetworkFailureMessage(errObj.message ?? '')
    ) {
      return new AssignmentServiceError(
        'network_error',
        'network_error',
        'Unable to reach Edge Function service. Check network connectivity and retry explicitly.',
      );
    }

    if (errObj.context && typeof (errObj.context as Response).json === 'function') {
      const response = errObj.context as Response;
      const status = typeof response.status === 'number' ? response.status : 500;
      try {
        const parsed = (await response.json()) as {
          error?: { code?: string; message?: string };
        };
        const code = parsed?.error?.code ?? 'edge_function_error';
        const message = parsed?.error?.message ?? errObj.message ?? 'Edge Function request failed.';
        return new AssignmentServiceError(classifyHttpStatus(status, code), code, message, {
          httpStatus: status,
        });
      } catch {
        return new AssignmentServiceError(
          classifyHttpStatus(status),
          'edge_function_error',
          errObj.message ?? `Edge Function failed with HTTP ${status}.`,
          { httpStatus: status },
        );
      }
    }

    if (typeof errObj.status === 'number') {
      return new AssignmentServiceError(
        classifyHttpStatus(errObj.status),
        'edge_function_error',
        errObj.message ?? 'Edge Function request failed.',
        { httpStatus: errObj.status },
      );
    }

    if (typeof errObj.message === 'string') {
      return new AssignmentServiceError('server_error', 'edge_function_error', errObj.message);
    }
  }

  return new AssignmentServiceError(
    'server_error',
    'edge_function_error',
    'Unexpected Edge Function invocation failure.',
  );
}

function classifyDirectRpcError(error: {
  message?: string;
  code?: string;
}): AssignmentServiceError {
  const message = error.message ?? 'Assignment query failed.';
  const code = error.code ?? 'rpc_error';
  const lower = message.toLowerCase();

  if (isNetworkFailureMessage(message)) {
    return new AssignmentServiceError('network_error', 'network_error', message);
  }
  if (code === '42501' || lower.includes('not authorized')) {
    return new AssignmentServiceError('forbidden', code, message, { httpStatus: 403 });
  }
  if (code === 'P0002' || lower.includes('not found')) {
    return new AssignmentServiceError('not_found', code, message, { httpStatus: 404 });
  }
  if (code === '22023' || lower.includes('invalid')) {
    return new AssignmentServiceError('validation_error', code, message, { httpStatus: 400 });
  }
  if (code === 'P0001') {
    return new AssignmentServiceError('conflict', code, message, { httpStatus: 409 });
  }
  if (code === 'PGRST301' || lower.includes('jwt')) {
    return new AssignmentServiceError('unauthorized', code, message, { httpStatus: 401 });
  }
  return new AssignmentServiceError('server_error', code, message, { httpStatus: 500 });
}

interface TeacherAssignmentJoinRow {
  id: string;
  quiz_id: string;
  assignment_code: string;
  title: string;
  status: AssignmentStatus;
  available_from: string;
  due_at: string | null;
  max_attempts: number | null;
  settings: unknown;
  created_at: string;
  updated_at: string;
  quizzes: {
    id: string;
    title: string;
    deleted_at: string | null;
    quiz_questions: Array<{ id: string }> | null;
  } | null;
}

function mapTeacherAssignmentRow(row: TeacherAssignmentJoinRow): TeacherAssignmentSummary {
  const isDeleted = !row.quizzes || row.quizzes.deleted_at !== null;
  return {
    id: row.id,
    quizId: row.quiz_id,
    quizTitle: row.quizzes?.title ?? 'Archived / Deleted Quiz',
    questionCount: Array.isArray(row.quizzes?.quiz_questions)
      ? row.quizzes.quiz_questions.length
      : 0,
    isSourceQuizDeleted: isDeleted,
    assignmentCode: row.assignment_code,
    title: row.title,
    status: row.status,
    availableFrom: row.available_from,
    dueAt: row.due_at,
    maxAttempts: row.max_attempts,
    settings: row.settings as TeacherAssignmentSummary['settings'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const TEACHER_ASSIGNMENT_SELECT_COLUMNS =
  'id, quiz_id, assignment_code, title, status, available_from, due_at, max_attempts, settings, created_at, updated_at, quizzes ( id, title, deleted_at, quiz_questions ( id ) )';

export interface AssignmentServiceOptions {
  clientOverride?: SupabaseClient<Database> | null;
  storageOverride?: Storage;
}

/**
 * Typed frontend client for EduGame Arena solo assignments.
 *
 * Separation of trust boundaries:
 * - Mutations call hardened Edge Functions via `functions.invoke` (never sending client actor IDs
 *   and never silently retrying non-idempotent requests).
 * - Read-only queries call `authenticated` Migration 11 RPCs (`open_quiz_assignment`,
 *   `get_solo_attempt_state`, `get_assignment_results`) and owner-scoped RLS SELECT queries.
 */
export class AssignmentService {
  private readonly clientOverride?: SupabaseClient<Database> | null;
  private readonly storageOverride?: Storage;

  constructor(options: AssignmentServiceOptions = {}) {
    this.clientOverride = options.clientOverride;
    this.storageOverride = options.storageOverride;
  }

  private async ensureBootstrappedClient(roleHint: UserRole): Promise<{
    client: SupabaseClient<Database>;
    userId: string;
  }> {
    const client = this.clientOverride !== undefined ? this.clientOverride : getSupabaseClient();
    if (!client) {
      throw new AssignmentServiceError(
        'unconfigured',
        'unconfigured',
        'Supabase client is not configured in this environment.',
      );
    }

    const bootstrap = await bootstrapSupabaseProfile({
      appRoleHint: roleHint,
      clientOverride: this.clientOverride,
      storageOverride: this.storageOverride,
    });

    if (bootstrap.status !== 'ready' || !bootstrap.userId) {
      throw mapBootstrapFailure(bootstrap);
    }

    return { client, userId: bootstrap.userId };
  }

  private async invokeMutationEdgeFunction<TResponse>(
    roleHint: UserRole,
    functionName: string,
    payload: Record<string, unknown>,
  ): Promise<TResponse> {
    const { client } = await this.ensureBootstrappedClient(roleHint);

    // Explicitly do NOT retry non-idempotent mutations automatically.
    try {
      const { data, error } = await client.functions.invoke<{ data?: TResponse; error?: unknown }>(
        functionName,
        {
          body: payload,
        },
      );

      if (error) {
        throw await parseEdgeError(error);
      }

      if (!data || typeof data !== 'object' || !('data' in data) || data.data === undefined) {
        throw new AssignmentServiceError(
          'server_error',
          'invalid_edge_response',
          `Edge Function "${functionName}" returned an unexpected response envelope.`,
          { httpStatus: 500 },
        );
      }

      return data.data;
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        throw error;
      }
      throw await parseEdgeError(error);
    }
  }

  // --------------------------------------------------------------------------
  // Edge Function Server Mutations (service_role RPCs behind JWT boundary)
  // --------------------------------------------------------------------------

  async createQuizAssignment(
    input: CreateQuizAssignmentInput,
  ): Promise<CreateQuizAssignmentResult> {
    const quizId = assertUuid(input.quizId, 'quizId');

    if (input.maxAttempts !== undefined && input.maxAttempts !== null) {
      if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 50) {
        throw new AssignmentServiceError(
          'validation_error',
          'invalid_max_attempts',
          'maxAttempts must be null (unlimited) or an integer between 1 and 50.',
          { httpStatus: 400 },
        );
      }
    }

    return this.invokeMutationEdgeFunction<CreateQuizAssignmentResult>(
      'guest_teacher',
      EDGE_FUNCTION_NAMES.createQuizAssignment,
      {
        quizId,
        title: input.title ?? null,
        availableFrom: input.availableFrom ?? null,
        dueAt: input.dueAt ?? null,
        maxAttempts: input.maxAttempts === undefined ? 1 : input.maxAttempts,
        settings: input.settings ?? {},
      },
    );
  }

  async updateAssignmentStatus(
    input: UpdateAssignmentStatusInput,
  ): Promise<UpdateAssignmentStatusResult> {
    const assignmentId = assertUuid(input.assignmentId, 'assignmentId');
    const status = assertValidStatus(input.status);

    return this.invokeMutationEdgeFunction<UpdateAssignmentStatusResult>(
      'guest_teacher',
      EDGE_FUNCTION_NAMES.updateAssignmentStatus,
      {
        assignmentId,
        status,
      },
    );
  }

  async startAssignmentAttempt(
    input: StartAssignmentAttemptInput,
  ): Promise<StartAssignmentAttemptResult> {
    const assignmentId = assertUuid(input.assignmentId, 'assignmentId');
    const nickname = input.nickname?.trim() || 'Student';
    if (!NICKNAME_REGEX.test(nickname)) {
      throw new AssignmentServiceError(
        'validation_error',
        'invalid_nickname',
        'Nickname must be 2-20 characters using letters, numbers, spaces, hyphens, or underscores.',
        { httpStatus: 400 },
      );
    }

    return this.invokeMutationEdgeFunction<StartAssignmentAttemptResult>(
      'guest_player',
      EDGE_FUNCTION_NAMES.startAssignmentAttempt,
      {
        assignmentId,
        nickname,
        avatarEmoji: input.avatarEmoji?.trim() || '🚀',
      },
    );
  }

  async submitSoloAnswer(input: SubmitSoloAnswerInput): Promise<SubmitSoloAnswerResult> {
    const attemptId = assertUuid(input.attemptId, 'attemptId');
    const sessionQuestionId = assertUuid(input.sessionQuestionId, 'sessionQuestionId');
    const submittedAnswer = assertUuid(input.submittedAnswer, 'submittedAnswer');

    return this.invokeMutationEdgeFunction<SubmitSoloAnswerResult>(
      'guest_player',
      EDGE_FUNCTION_NAMES.submitSoloAnswer,
      {
        attemptId,
        sessionQuestionId,
        submittedAnswer,
      },
    );
  }

  async advanceSoloQuestion(input: AdvanceSoloQuestionInput): Promise<AdvanceSoloQuestionResult> {
    const attemptId = assertUuid(input.attemptId, 'attemptId');
    if (input.expectedIndex !== undefined && input.expectedIndex !== null) {
      if (!Number.isInteger(input.expectedIndex) || input.expectedIndex < 0) {
        throw new AssignmentServiceError(
          'validation_error',
          'invalid_expected_index',
          'expectedIndex must be a non-negative integer or null.',
          { httpStatus: 400 },
        );
      }
    }

    return this.invokeMutationEdgeFunction<AdvanceSoloQuestionResult>(
      'guest_player',
      EDGE_FUNCTION_NAMES.advanceSoloQuestion,
      {
        attemptId,
        expectedIndex: input.expectedIndex ?? null,
      },
    );
  }

  async completeSoloAttempt(input: CompleteSoloAttemptInput): Promise<CompleteSoloAttemptResult> {
    const attemptId = assertUuid(input.attemptId, 'attemptId');

    return this.invokeMutationEdgeFunction<CompleteSoloAttemptResult>(
      'guest_player',
      EDGE_FUNCTION_NAMES.completeSoloAttempt,
      {
        attemptId,
      },
    );
  }

  // --------------------------------------------------------------------------
  // Authenticated Read-Only RPCs & Owner-Scoped RLS SELECTs
  // --------------------------------------------------------------------------

  async openQuizAssignment(rawAssignmentCode: string): Promise<OpenQuizAssignmentResult> {
    const normalizedCode = normalizeAssignmentCode(rawAssignmentCode);
    if (!isValidAssignmentCodeFormat(normalizedCode)) {
      throw new AssignmentServiceError(
        'validation_error',
        'invalid_assignment_code',
        'Assignment code must be 8 characters from the EduGame Arena alphabet.',
        { httpStatus: 400 },
      );
    }

    const { client } = await this.ensureBootstrappedClient('guest_player');

    try {
      const { data, error } = await client.rpc('open_quiz_assignment', {
        p_assignment_code: normalizedCode,
      });

      if (error) {
        throw classifyDirectRpcError(error);
      }

      return data as unknown as OpenQuizAssignmentResult;
    } catch (error) {
      if (error instanceof AssignmentServiceError) throw error;
      throw classifyDirectRpcError({
        message: error instanceof Error ? error.message : 'Unable to open assignment.',
      });
    }
  }

  async getSoloAttemptState(attemptId: string): Promise<GetSoloAttemptStateResult> {
    const validId = assertUuid(attemptId, 'attemptId');
    const { client } = await this.ensureBootstrappedClient('guest_player');

    try {
      const { data, error } = await client.rpc('get_solo_attempt_state', {
        p_attempt_id: validId,
      });

      if (error) {
        throw classifyDirectRpcError(error);
      }

      return data as unknown as GetSoloAttemptStateResult;
    } catch (error) {
      if (error instanceof AssignmentServiceError) throw error;
      throw classifyDirectRpcError({
        message: error instanceof Error ? error.message : 'Unable to load solo attempt state.',
      });
    }
  }

  async getAssignmentResults(assignmentId: string): Promise<GetAssignmentResultsResult> {
    const validId = assertUuid(assignmentId, 'assignmentId');
    const { client } = await this.ensureBootstrappedClient('guest_teacher');

    try {
      const { data, error } = await client.rpc('get_assignment_results', {
        p_assignment_id: validId,
      });

      if (error) {
        throw classifyDirectRpcError(error);
      }

      return data as unknown as GetAssignmentResultsResult;
    } catch (error) {
      if (error instanceof AssignmentServiceError) throw error;
      throw classifyDirectRpcError({
        message: error instanceof Error ? error.message : 'Unable to load assignment results.',
      });
    }
  }

  async listTeacherAssignments(): Promise<TeacherAssignmentSummary[]> {
    const { client, userId } = await this.ensureBootstrappedClient('guest_teacher');

    try {
      const { data, error } = await client
        .from('quiz_assignments')
        .select(TEACHER_ASSIGNMENT_SELECT_COLUMNS)
        .eq('teacher_auth_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        throw classifyDirectRpcError(error);
      }

      const rows = (data ?? []) as unknown as TeacherAssignmentJoinRow[];
      return rows.map(mapTeacherAssignmentRow);
    } catch (error) {
      if (error instanceof AssignmentServiceError) throw error;
      throw classifyDirectRpcError({
        message: error instanceof Error ? error.message : 'Unable to list teacher assignments.',
      });
    }
  }

  async getTeacherAssignmentDetail(assignmentId: string): Promise<TeacherAssignmentSummary | null> {
    const validId = assertUuid(assignmentId, 'assignmentId');
    const { client, userId } = await this.ensureBootstrappedClient('guest_teacher');

    try {
      const { data, error } = await client
        .from('quiz_assignments')
        .select(TEACHER_ASSIGNMENT_SELECT_COLUMNS)
        .eq('id', validId)
        .eq('teacher_auth_id', userId)
        .maybeSingle();

      if (error) {
        throw classifyDirectRpcError(error);
      }

      if (!data) {
        return null;
      }

      return mapTeacherAssignmentRow(data as unknown as TeacherAssignmentJoinRow);
    } catch (error) {
      if (error instanceof AssignmentServiceError) throw error;
      throw classifyDirectRpcError({
        message: error instanceof Error ? error.message : 'Unable to load assignment details.',
      });
    }
  }
}

export const assignmentService = new AssignmentService();
