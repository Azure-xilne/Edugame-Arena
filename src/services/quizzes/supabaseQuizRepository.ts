import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CreateQuizInput,
  Question,
  Quiz,
  QuizStatus,
  UpdateQuizInput,
} from '../../features/quizzes/types';
import type {
  CompetitionMode,
  GameMode,
  GradeLevel,
  QuestionType,
} from '../../game-engine/contracts';
import {
  bootstrapSupabaseProfile,
  getSupabaseClient,
  type ProfileBootstrapResult,
} from '../supabase';
import type {
  CloudQuizRpcResponse,
  Database,
  ImportLocalQuizFailure,
  ImportLocalQuizMapping,
  ImportLocalQuizzesRpcResponse,
  Json,
  SoftDeleteQuizRpcResponse,
} from '../supabase/types';
import type { CloudQuizRepository } from './types';

export const CLOUD_QUIZ_MAP_STORAGE_KEY = 'edugame_arena_cloud_quiz_mappings_v1';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMPORT_BATCH_SIZE = 50;

export type CloudQuizErrorCategory =
  | 'unconfigured'
  | 'disabled_in_dashboard'
  | 'session_expired'
  | 'identity_mismatch'
  | 'network_error'
  | 'profile_bootstrap_failed'
  | 'validation_error'
  | 'authorization_error'
  | 'not_found'
  | 'unknown';

export class CloudQuizSyncError extends Error {
  readonly category: CloudQuizErrorCategory;
  readonly sqlstate?: string;
  readonly requiredDashboardAction?: string;
  readonly verifiedAuthUserId?: string;

  constructor(
    category: CloudQuizErrorCategory,
    message: string,
    options?: {
      sqlstate?: string;
      requiredDashboardAction?: string;
      verifiedAuthUserId?: string;
    },
  ) {
    super(message);
    this.name = 'CloudQuizSyncError';
    this.category = category;
    this.sqlstate = options?.sqlstate;
    this.requiredDashboardAction = options?.requiredDashboardAction;
    this.verifiedAuthUserId = options?.verifiedAuthUserId;
  }
}

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

interface CloudQuizMappingEnvelope {
  version: 1;
  byUserId: Record<string, Record<string, string>>;
}

function getSafeStorage(storageOverride?: Storage): Storage | null {
  if (storageOverride) return storageOverride;
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    return window.localStorage;
  }
  return null;
}

export class CloudQuizMappingStore {
  private readonly storageOverride?: Storage;
  private memoryFallback: CloudQuizMappingEnvelope = { version: 1, byUserId: {} };

  constructor(storageOverride?: Storage) {
    this.storageOverride = storageOverride;
  }

  private readEnvelope(): CloudQuizMappingEnvelope {
    const store = getSafeStorage(this.storageOverride);
    if (!store) {
      return this.memoryFallback;
    }

    try {
      const raw = store.getItem(CLOUD_QUIZ_MAP_STORAGE_KEY);
      if (!raw) return { version: 1, byUserId: {} };
      const parsed = JSON.parse(raw) as Partial<CloudQuizMappingEnvelope>;
      if (parsed?.version !== 1 || !parsed.byUserId || typeof parsed.byUserId !== 'object') {
        return { version: 1, byUserId: {} };
      }
      const sanitized: Record<string, Record<string, string>> = {};
      for (const [uid, map] of Object.entries(parsed.byUserId)) {
        if (!map || typeof map !== 'object') continue;
        const userMap: Record<string, string> = {};
        for (const [legacyId, cloudId] of Object.entries(map)) {
          if (typeof legacyId === 'string' && typeof cloudId === 'string' && isUuid(cloudId)) {
            userMap[legacyId] = cloudId;
          }
        }
        sanitized[uid] = userMap;
      }
      return { version: 1, byUserId: sanitized };
    } catch {
      return { version: 1, byUserId: {} };
    }
  }

  private writeEnvelope(envelope: CloudQuizMappingEnvelope): void {
    this.memoryFallback = envelope;
    const store = getSafeStorage(this.storageOverride);
    if (!store) return;

    try {
      store.setItem(CLOUD_QUIZ_MAP_STORAGE_KEY, JSON.stringify(envelope));
    } catch {
      // Ignore private browsing or storage quota limits cleanly.
    }
  }

  getAllMappings(userId: string): Record<string, string> {
    const env = this.readEnvelope();
    return { ...(env.byUserId[userId] ?? {}) };
  }

  getMappedCloudId(userId: string, legacyLocalId: string): string | null {
    const env = this.readEnvelope();
    const mapped = env.byUserId[userId]?.[legacyLocalId];
    return typeof mapped === 'string' && isUuid(mapped) ? mapped : null;
  }

  recordMappings(userId: string, entries: Array<{ legacyLocalId: string; quizId: string }>): void {
    if (entries.length === 0) return;
    const env = this.readEnvelope();
    const current = { ...(env.byUserId[userId] ?? {}) };
    let changed = false;

    for (const entry of entries) {
      if (
        entry.legacyLocalId &&
        isUuid(entry.quizId) &&
        current[entry.legacyLocalId] !== entry.quizId
      ) {
        current[entry.legacyLocalId] = entry.quizId;
        changed = true;
      }
    }

    if (changed) {
      env.byUserId[userId] = current;
      this.writeEnvelope(env);
    }
  }

  removeMappingByCloudId(userId: string, cloudQuizId: string): void {
    const env = this.readEnvelope();
    const current = env.byUserId[userId];
    if (!current) return;

    let changed = false;
    const next: Record<string, string> = {};
    for (const [legacyId, mappedCloudId] of Object.entries(current)) {
      if (mappedCloudId === cloudQuizId) {
        changed = true;
      } else {
        next[legacyId] = mappedCloudId;
      }
    }

    if (changed) {
      env.byUserId[userId] = next;
      this.writeEnvelope(env);
    }
  }
}

interface SelectQuizOptionRow {
  id: string;
  order_index: number;
  label: string;
  is_correct: boolean;
}

interface SelectQuizQuestionRow {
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
  question_options: SelectQuizOptionRow[] | null;
}

interface SelectQuizRow {
  id: string;
  owner_auth_id: string | null;
  legacy_local_id: string | null;
  title: string;
  description: string;
  subject: string;
  grade_level: GradeLevel;
  game_mode: GameMode;
  default_competition_mode: CompetitionMode;
  status: 'draft' | 'ready' | 'archived';
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  quiz_questions: SelectQuizQuestionRow[] | null;
}

function normalizeCorrectAnswer(value: Json): string | string[] {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return '';
}

function mapSelectRowToQuiz(row: SelectQuizRow, fallbackTeacherId: string): Quiz {
  const sortedQuestions = [...(row.quiz_questions ?? [])].sort(
    (a, b) => a.order_index - b.order_index,
  );

  const questions: Question[] = sortedQuestions.map((q) => {
    const sortedOptions = [...(q.question_options ?? [])]
      .sort((a, b) => a.order_index - b.order_index)
      .map((opt) => ({
        id: opt.id,
        label: opt.label,
        isCorrect: opt.is_correct,
      }));

    return {
      id: q.id,
      quizId: q.quiz_id,
      orderIndex: q.order_index,
      type: q.question_type,
      prompt: q.prompt,
      options: sortedOptions,
      correctAnswer: normalizeCorrectAnswer(q.correct_answer),
      explanation: q.explanation ?? undefined,
      points: q.points,
      timeLimitSeconds: q.time_limit_seconds,
      mediaUrl: q.media_url ?? undefined,
    };
  });

  const normalizedStatus: QuizStatus = row.status === 'ready' ? 'ready' : 'draft';

  return {
    id: row.id,
    teacherId: row.owner_auth_id ?? fallbackTeacherId,
    ownerAuthId: row.owner_auth_id ?? fallbackTeacherId,
    ownershipStatus: 'verified_auth_user',
    legacyLocalId: row.legacy_local_id ?? undefined,
    persistenceSource: 'cloud',
    title: row.title,
    description: row.description ?? '',
    subject: row.subject,
    gradeLevel: row.grade_level,
    gameMode: row.game_mode,
    competitionMode: row.default_competition_mode,
    status: normalizedStatus,
    questions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRpcQuizToDomainQuiz(rpcQuiz: CloudQuizRpcResponse, fallbackTeacherId: string): Quiz {
  const sortedQuestions = [...(rpcQuiz.questions ?? [])].sort(
    (a, b) => a.orderIndex - b.orderIndex,
  );

  const questions: Question[] = sortedQuestions.map((q) => ({
    id: q.id,
    quizId: q.quizId,
    orderIndex: q.orderIndex,
    type: q.type,
    prompt: q.prompt,
    options: [...(q.options ?? [])]
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((opt) => ({
        id: opt.id,
        label: opt.label,
        isCorrect: opt.isCorrect,
      })),
    correctAnswer: normalizeCorrectAnswer(q.correctAnswer),
    explanation: q.explanation ?? undefined,
    points: q.points,
    timeLimitSeconds: q.timeLimitSeconds,
    mediaUrl: q.mediaUrl ?? undefined,
  }));

  const normalizedStatus: QuizStatus = rpcQuiz.status === 'ready' ? 'ready' : 'draft';

  return {
    id: rpcQuiz.id,
    teacherId: rpcQuiz.ownerAuthId ?? fallbackTeacherId,
    ownerAuthId: rpcQuiz.ownerAuthId ?? fallbackTeacherId,
    ownershipStatus: 'verified_auth_user',
    legacyLocalId: rpcQuiz.legacyLocalId ?? undefined,
    persistenceSource: 'cloud',
    title: rpcQuiz.title,
    description: rpcQuiz.description ?? '',
    subject: rpcQuiz.subject,
    gradeLevel: rpcQuiz.gradeLevel,
    gameMode: rpcQuiz.gameMode,
    competitionMode: rpcQuiz.competitionMode,
    status: normalizedStatus,
    questions,
    createdAt: rpcQuiz.createdAt,
    updatedAt: rpcQuiz.updatedAt,
  };
}

function buildRpcQuizPayload(
  payload: {
    id?: string;
    title: string;
    description?: string;
    subject: string;
    gradeLevel: GradeLevel;
    gameMode: GameMode;
    competitionMode?: CompetitionMode;
    status?: QuizStatus;
    questions: Array<Omit<Question, 'id' | 'quizId' | 'orderIndex'> & { id?: string }>;
  },
  cloudId?: string,
): Record<string, Json> {
  const result: Record<string, Json> = {
    title: payload.title,
    description: payload.description ?? '',
    subject: payload.subject,
    gradeLevel: payload.gradeLevel,
    gameMode: payload.gameMode,
    competitionMode: payload.competitionMode ?? 'individual',
    status: payload.status ?? 'draft',
    questions: payload.questions.map((question) => ({
      ...(question.id ? { id: question.id } : {}),
      type: question.type,
      prompt: question.prompt,
      correctAnswer: question.correctAnswer,
      ...(question.explanation ? { explanation: question.explanation } : {}),
      points: question.points,
      timeLimitSeconds: question.timeLimitSeconds,
      ...(question.mediaUrl ? { mediaUrl: question.mediaUrl } : {}),
      options: question.options.map((opt) => ({
        id: opt.id,
        label: opt.label,
      })),
    })),
  };

  if (cloudId) {
    result.id = cloudId;
  } else if (payload.id) {
    result.id = payload.id;
  }

  return result;
}

function classifySupabaseError(
  error: { message: string; code?: string },
  verifiedAuthUserId?: string,
): CloudQuizSyncError {
  const msg = error.message || 'Cloud quiz request failed.';
  const normalized = msg.toLowerCase();
  const code = error.code;

  if (
    normalized.includes('failed to fetch') ||
    normalized.includes('network') ||
    normalized.includes('fetch failed') ||
    normalized.includes('enotfound') ||
    normalized.includes('timeout')
  ) {
    return new CloudQuizSyncError('network_error', msg, {
      sqlstate: code,
      verifiedAuthUserId,
    });
  }

  if (
    code === '42501' ||
    normalized.includes('not authorized') ||
    normalized.includes('account_deletion_pending')
  ) {
    return new CloudQuizSyncError('authorization_error', msg, {
      sqlstate: code,
      verifiedAuthUserId,
    });
  }

  if (code === 'P0002' || normalized.includes('not found') || normalized.includes('quiz_deleted')) {
    return new CloudQuizSyncError('not_found', msg, { sqlstate: code, verifiedAuthUserId });
  }

  if (
    code === '22023' ||
    normalized.includes('must be') ||
    normalized.includes('required') ||
    normalized.includes('invalid')
  ) {
    return new CloudQuizSyncError('validation_error', msg, {
      sqlstate: code,
      verifiedAuthUserId,
    });
  }

  if (code === 'PGRST301' || normalized.includes('jwt') || normalized.includes('expired')) {
    return new CloudQuizSyncError('session_expired', msg, { sqlstate: code });
  }

  return new CloudQuizSyncError('unknown', msg, { sqlstate: code, verifiedAuthUserId });
}

function mapBootstrapFailureToError(bootstrap: ProfileBootstrapResult): CloudQuizSyncError {
  switch (bootstrap.status) {
    case 'unconfigured':
      return new CloudQuizSyncError('unconfigured', bootstrap.message);
    case 'disabled_in_dashboard':
      return new CloudQuizSyncError('disabled_in_dashboard', bootstrap.message, {
        requiredDashboardAction: bootstrap.requiredDashboardAction,
      });
    case 'session_expired':
      return new CloudQuizSyncError('session_expired', bootstrap.message, {
        sqlstate: bootstrap.errorCode,
      });
    case 'identity_mismatch':
      return new CloudQuizSyncError('identity_mismatch', bootstrap.message, {
        sqlstate: bootstrap.errorCode,
      });
    case 'network_error':
      return new CloudQuizSyncError('network_error', bootstrap.message, {
        sqlstate: bootstrap.errorCode,
        verifiedAuthUserId: bootstrap.identityVerified ? bootstrap.userId : undefined,
      });
    default:
      return new CloudQuizSyncError('profile_bootstrap_failed', bootstrap.message, {
        sqlstate: bootstrap.errorCode,
      });
  }
}

export interface SupabaseQuizRepositoryOptions {
  clientOverride?: SupabaseClient<Database> | null;
  storageOverride?: Storage;
  displayName?: string;
}

const QUIZ_SELECT_COLUMNS = `
  id,
  owner_auth_id,
  legacy_local_id,
  title,
  description,
  subject,
  grade_level,
  game_mode,
  default_competition_mode,
  status,
  deleted_at,
  created_at,
  updated_at,
  quiz_questions (
    id,
    quiz_id,
    order_index,
    question_type,
    prompt,
    correct_answer,
    explanation,
    points,
    time_limit_seconds,
    media_url,
    question_options (
      id,
      order_index,
      label,
      is_correct
    )
  )
`;

/**
 * Cloud-backed quiz repository communicating strictly through verified Migration 08 RPCs
 * (`upsert_my_profile`, `save_quiz`, `import_local_quizzes`, `soft_delete_quiz`) and
 * owner-scoped RLS SELECT queries (Migration 10).
 */
export class SupabaseQuizRepository implements CloudQuizRepository {
  private readonly clientOverride?: SupabaseClient<Database> | null;
  private readonly storageOverride?: Storage;
  private readonly displayName?: string;
  readonly mappingStore: CloudQuizMappingStore;

  constructor(options: SupabaseQuizRepositoryOptions = {}) {
    this.clientOverride = options.clientOverride;
    this.storageOverride = options.storageOverride;
    this.displayName = options.displayName;
    this.mappingStore = new CloudQuizMappingStore(options.storageOverride);
  }

  private getClientOrThrow(): SupabaseClient<Database> {
    const client = this.clientOverride !== undefined ? this.clientOverride : getSupabaseClient();
    if (!client) {
      throw new CloudQuizSyncError(
        'unconfigured',
        'Supabase client is not configured in this environment.',
      );
    }
    return client;
  }

  async ensureAuthenticatedTeacher(): Promise<{
    client: SupabaseClient<Database>;
    userId: string;
    bootstrap: ProfileBootstrapResult;
  }> {
    const bootstrap = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      displayName: this.displayName,
      clientOverride: this.clientOverride,
      storageOverride: this.storageOverride,
    });

    if (bootstrap.status !== 'ready' || !bootstrap.userId) {
      throw mapBootstrapFailureToError(bootstrap);
    }

    return {
      client: this.getClientOrThrow(),
      userId: bootstrap.userId,
      bootstrap,
    };
  }

  async resolveCloudQuizId(idOrLegacyId: string): Promise<string | null> {
    const trimmed = idOrLegacyId.trim();
    if (!trimmed) return null;
    if (isUuid(trimmed)) return trimmed;

    const { userId } = await this.ensureAuthenticatedTeacher();
    return this.mappingStore.getMappedCloudId(userId, trimmed);
  }

  getCachedMappingMap(userId: string): Record<string, string> {
    return this.mappingStore.getAllMappings(userId);
  }

  async listQuizzes(): Promise<Quiz[]> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();

    try {
      const { data, error } = await client
        .from('quizzes')
        .select(QUIZ_SELECT_COLUMNS)
        .eq('owner_auth_id', userId)
        .is('deleted_at', null)
        .order('updated_at', { ascending: false });

      if (error) {
        throw classifySupabaseError(error, userId);
      }

      const rows = (Array.isArray(data) ? data : []) as unknown as SelectQuizRow[];
      const activeRows = rows.filter(
        (row) =>
          row.deleted_at === null &&
          row.status !== 'archived' &&
          (!row.owner_auth_id || row.owner_auth_id === userId),
      );

      const discoveredMappings: Array<{ legacyLocalId: string; quizId: string }> = [];
      const quizzes = activeRows.map((row) => {
        if (row.legacy_local_id && isUuid(row.id)) {
          discoveredMappings.push({
            legacyLocalId: row.legacy_local_id,
            quizId: row.id,
          });
        }
        return mapSelectRowToQuiz(row, userId);
      });

      this.mappingStore.recordMappings(userId, discoveredMappings);
      return quizzes;
    } catch (error) {
      if (error instanceof CloudQuizSyncError) throw error;
      const msg = error instanceof Error ? error.message : 'Unable to load cloud quizzes.';
      throw classifySupabaseError({ message: msg }, userId);
    }
  }

  async getQuiz(idOrLegacyId: string): Promise<Quiz | null> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();
    const targetId = isUuid(idOrLegacyId)
      ? idOrLegacyId.trim()
      : this.mappingStore.getMappedCloudId(userId, idOrLegacyId.trim());

    if (!targetId) {
      return null;
    }

    try {
      const { data, error } = await client
        .from('quizzes')
        .select(QUIZ_SELECT_COLUMNS)
        .eq('id', targetId)
        .eq('owner_auth_id', userId)
        .is('deleted_at', null)
        .maybeSingle();

      if (error) {
        throw classifySupabaseError(error);
      }

      if (!data) {
        return null;
      }

      const row = data as unknown as SelectQuizRow;
      if (row.deleted_at !== null || row.status === 'archived') {
        return null;
      }

      if (row.legacy_local_id && isUuid(row.id)) {
        this.mappingStore.recordMappings(userId, [
          { legacyLocalId: row.legacy_local_id, quizId: row.id },
        ]);
      }

      return mapSelectRowToQuiz(row, userId);
    } catch (error) {
      if (error instanceof CloudQuizSyncError) throw error;
      const msg = error instanceof Error ? error.message : 'Unable to load cloud quiz.';
      throw classifySupabaseError({ message: msg });
    }
  }

  async createQuiz(input: CreateQuizInput): Promise<Quiz> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();

    // Never pass a client-generated local ID when creating a new cloud quiz;
    // PostgreSQL `save_quiz` assigns the authoritative server UUID.
    const rpcPayload = buildRpcQuizPayload({
      title: input.title,
      description: input.description,
      subject: input.subject,
      gradeLevel: input.gradeLevel,
      gameMode: input.gameMode,
      competitionMode: input.competitionMode,
      status: input.status,
      questions: input.questions,
    });

    try {
      const { data, error } = await client.rpc('save_quiz', {
        p_payload: rpcPayload,
      });

      if (error) {
        throw classifySupabaseError(error, userId);
      }

      if (!data || typeof data !== 'object') {
        throw new CloudQuizSyncError('unknown', 'save_quiz returned an empty response.', {
          verifiedAuthUserId: userId,
        });
      }

      return mapRpcQuizToDomainQuiz(data as unknown as CloudQuizRpcResponse, userId);
    } catch (error) {
      if (error instanceof CloudQuizSyncError) throw error;
      const msg = error instanceof Error ? error.message : 'Unable to save new cloud quiz.';
      throw classifySupabaseError({ message: msg }, userId);
    }
  }

  async updateQuiz(idOrLegacyId: string, input: UpdateQuizInput): Promise<Quiz> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();
    const resolvedCloudId = isUuid(idOrLegacyId)
      ? idOrLegacyId.trim()
      : this.mappingStore.getMappedCloudId(userId, idOrLegacyId.trim());

    if (!resolvedCloudId) {
      throw new CloudQuizSyncError(
        'not_found',
        `Quiz "${idOrLegacyId}" does not have an authoritative cloud UUID yet.`,
      );
    }

    const existing = await this.getQuiz(resolvedCloudId);
    if (!existing) {
      throw new CloudQuizSyncError(
        'not_found',
        `Cloud quiz "${resolvedCloudId}" was not found or is not owned by the active teacher.`,
      );
    }

    const rpcPayload = buildRpcQuizPayload(
      {
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        subject: input.subject ?? existing.subject,
        gradeLevel: input.gradeLevel ?? existing.gradeLevel,
        gameMode: input.gameMode ?? existing.gameMode,
        competitionMode: input.competitionMode ?? existing.competitionMode,
        status: input.status ?? existing.status,
        questions: input.questions ?? existing.questions,
      },
      existing.id,
    );

    try {
      const { data, error } = await client.rpc('save_quiz', {
        p_payload: rpcPayload,
      });

      if (error) {
        throw classifySupabaseError(error, userId);
      }

      if (!data || typeof data !== 'object') {
        throw new CloudQuizSyncError('unknown', 'save_quiz returned an empty response.', {
          verifiedAuthUserId: userId,
        });
      }

      return mapRpcQuizToDomainQuiz(data as unknown as CloudQuizRpcResponse, userId);
    } catch (error) {
      if (error instanceof CloudQuizSyncError) throw error;
      const msg = error instanceof Error ? error.message : 'Unable to update cloud quiz.';
      throw classifySupabaseError({ message: msg }, userId);
    }
  }

  async duplicateQuiz(idOrLegacyId: string): Promise<Quiz> {
    const source = await this.getQuiz(idOrLegacyId);
    if (!source) {
      throw new CloudQuizSyncError(
        'not_found',
        `Cannot duplicate missing cloud quiz "${idOrLegacyId}".`,
      );
    }

    const copyTitle = source.title.endsWith('(Copy)')
      ? `${source.title} 2`.slice(0, 120)
      : `${source.title} (Copy)`.slice(0, 120);

    // Strip question IDs so save_quiz assigns fresh server UUIDs for the duplicated quiz.
    // Keep temporary client option IDs so correctAnswer stays synchronized across remapping.
    return this.createQuiz({
      title: copyTitle,
      description: source.description,
      subject: source.subject,
      gradeLevel: source.gradeLevel,
      gameMode: source.gameMode,
      competitionMode: source.competitionMode,
      status: 'draft',
      questions: source.questions.map((question) => ({
        type: question.type,
        prompt: question.prompt,
        options: question.options.map((opt) => ({
          id: opt.id,
          label: opt.label,
          isCorrect: opt.isCorrect,
        })),
        correctAnswer: question.correctAnswer,
        explanation: question.explanation,
        points: question.points,
        timeLimitSeconds: question.timeLimitSeconds,
        mediaUrl: question.mediaUrl,
      })),
    });
  }

  async softDeleteQuiz(idOrLegacyId: string): Promise<SoftDeleteQuizRpcResponse | null> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();
    const resolvedCloudId = isUuid(idOrLegacyId)
      ? idOrLegacyId.trim()
      : this.mappingStore.getMappedCloudId(userId, idOrLegacyId.trim());

    if (!resolvedCloudId) {
      return null;
    }

    try {
      const { data, error } = await client.rpc('soft_delete_quiz', {
        p_quiz_id: resolvedCloudId,
      });

      if (error) {
        throw classifySupabaseError(error);
      }

      this.mappingStore.removeMappingByCloudId(userId, resolvedCloudId);
      return data as unknown as SoftDeleteQuizRpcResponse;
    } catch (error) {
      if (error instanceof CloudQuizSyncError) throw error;
      const msg = error instanceof Error ? error.message : 'Unable to soft-delete cloud quiz.';
      throw classifySupabaseError({ message: msg });
    }
  }

  async importLocalQuizzes(
    drafts: Quiz[],
    options?: { eligibleDraftIds?: Set<string> },
  ): Promise<ImportLocalQuizzesRpcResponse> {
    const { client, userId } = await this.ensureAuthenticatedTeacher();
    const filteredDrafts = options?.eligibleDraftIds
      ? drafts.filter((draft) => options.eligibleDraftIds!.has(draft.id))
      : drafts;

    if (filteredDrafts.length === 0) {
      return {
        importedCount: 0,
        alreadyImportedCount: 0,
        failedCount: 0,
        mappings: [],
        failures: [],
      };
    }

    let importedCount = 0;
    let alreadyImportedCount = 0;
    let failedCount = 0;
    const allMappings: ImportLocalQuizMapping[] = [];
    const allFailures: ImportLocalQuizFailure[] = [];

    for (let offset = 0; offset < filteredDrafts.length; offset += IMPORT_BATCH_SIZE) {
      const batch = filteredDrafts.slice(offset, offset + IMPORT_BATCH_SIZE);
      const batchPayload = batch.map((draft) => buildRpcQuizPayload(draft));

      try {
        const { data, error } = await client.rpc('import_local_quizzes', {
          p_drafts: batchPayload,
        });

        if (error) {
          throw classifySupabaseError(error, userId);
        }

        const result = data as unknown as ImportLocalQuizzesRpcResponse;
        importedCount += result.importedCount ?? 0;
        alreadyImportedCount += result.alreadyImportedCount ?? 0;
        failedCount += result.failedCount ?? 0;

        if (Array.isArray(result.mappings)) {
          allMappings.push(...result.mappings);
          this.mappingStore.recordMappings(
            userId,
            result.mappings.map((m) => ({
              legacyLocalId: m.legacyLocalId,
              quizId: m.quizId,
            })),
          );
        }

        if (Array.isArray(result.failures)) {
          allFailures.push(
            ...result.failures.map((f) => ({
              ...f,
              index: offset + f.index,
            })),
          );
        }
      } catch (error) {
        if (error instanceof CloudQuizSyncError) throw error;
        const msg =
          error instanceof Error ? error.message : 'Unable to import local quizzes to Supabase.';
        throw classifySupabaseError({ message: msg }, userId);
      }
    }

    return {
      importedCount,
      alreadyImportedCount,
      failedCount,
      mappings: allMappings,
      failures: allFailures,
    };
  }
}
