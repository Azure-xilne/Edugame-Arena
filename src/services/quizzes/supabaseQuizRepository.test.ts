import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateQuizInput, Quiz } from '../../features/quizzes/types';
import { resetProfileBootstrapCache } from '../supabase/authBootstrap';
import type { Database } from '../supabase/types';
import { LocalStorageQuizRepository } from './localStorageQuizRepository';
import { TeacherQuizSyncService } from './quizSyncService';
import {
  CLOUD_QUIZ_MAP_STORAGE_KEY,
  CloudQuizSyncError,
  SupabaseQuizRepository,
} from './supabaseQuizRepository';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function sampleCreateInput(title = 'Decimals Blitz'): CreateQuizInput {
  return {
    title,
    description: 'Practice decimal operations',
    subject: 'Mathematics',
    gradeLevel: 'junior_high',
    gameMode: 'quick-quiz',
    competitionMode: 'individual',
    status: 'ready',
    questions: [
      {
        type: 'multiple_choice',
        prompt: 'What is 0.5 + 0.25?',
        options: [
          { id: 'opt_1', label: '0.75', isCorrect: true },
          { id: 'opt_2', label: '0.30', isCorrect: false },
        ],
        correctAnswer: 'opt_1',
        points: 1000,
        timeLimitSeconds: 20,
      },
    ],
  };
}

interface MockQuizRow {
  id: string;
  owner_auth_id: string | null;
  legacy_local_id: string | null;
  title: string;
  description: string;
  subject: string;
  grade_level: string;
  game_mode: string;
  default_competition_mode: string;
  status: 'draft' | 'ready' | 'archived';
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  quiz_questions: Array<{
    id: string;
    quiz_id: string;
    order_index: number;
    question_type: string;
    prompt: string;
    correct_answer: unknown;
    explanation: string | null;
    points: number;
    time_limit_seconds: number;
    media_url: string | null;
    question_options: Array<{
      id: string;
      order_index: number;
      label: string;
      is_correct: boolean;
    }>;
  }>;
}

class InMemorySupabaseBackend {
  readonly userId: string;
  readonly rows = new Map<string, MockQuizRow>();
  private uuidSeq = 1;
  anonymousDisabled = false;
  profileRpcError: { message: string; code?: string } | null = null;
  networkErrorOn: Set<string> = new Set();
  validationErrorOnSave: { message: string; code?: string } | null = null;
  forcedFailLegacyId: string | null = null;
  selectSpy = vi.fn();

  constructor(userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') {
    this.userId = userId;
  }

  nextUuid(prefixHex = '00000000'): string {
    const suffix = String(this.uuidSeq++).padStart(12, '0');
    return `${prefixHex}-1111-4111-8111-${suffix}`;
  }

  private maybeNetworkError(op: string) {
    if (this.networkErrorOn.has(op)) {
      return { message: 'Failed to fetch', code: 'NETWORK_ERROR' };
    }
    return null;
  }

  createClient(): SupabaseClient<Database> {
    let activeUser: { id: string; is_anonymous: boolean } | null = null;

    const buildQuery = () => {
      const filters: Record<string, unknown> = {};
      let filterDeletedNull = false;

      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters[col] = val;
          return chain;
        },
        is: (col: string, val: unknown) => {
          if (col === 'deleted_at' && val === null) {
            filterDeletedNull = true;
          }
          return chain;
        },
        order: async () => {
          this.selectSpy(filters);
          const netErr = this.maybeNetworkError('select');
          if (netErr) return { data: null, error: netErr };

          const list = Array.from(this.rows.values()).filter((row) => {
            if (filters.owner_auth_id && row.owner_auth_id !== filters.owner_auth_id) return false;
            if (filters.id && row.id !== filters.id) return false;
            if (filterDeletedNull && row.deleted_at !== null) return false;
            return true;
          });

          list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
          return { data: list, error: null };
        },
        maybeSingle: async () => {
          this.selectSpy(filters);
          const netErr = this.maybeNetworkError('select');
          if (netErr) return { data: null, error: netErr };

          const match =
            Array.from(this.rows.values()).find((row) => {
              if (filters.id && row.id !== filters.id) return false;
              if (filters.owner_auth_id && row.owner_auth_id !== filters.owner_auth_id) {
                return false;
              }
              if (filterDeletedNull && row.deleted_at !== null) return false;
              return true;
            }) ?? null;

          return { data: match, error: null };
        },
      };
      return chain;
    };

    const client = {
      auth: {
        getSession: async () => ({
          data: { session: activeUser ? { user: activeUser } : null },
          error: null,
        }),
        getUser: async () => ({
          data: { user: activeUser },
          error: null,
        }),
        signInAnonymously: async () => {
          const netErr = this.maybeNetworkError('auth');
          if (netErr) {
            return { data: { user: null, session: null }, error: netErr };
          }
          if (this.anonymousDisabled) {
            return {
              data: { user: null, session: null },
              error: {
                message: 'Anonymous sign-ins are disabled',
                code: 'anonymous_provider_disabled',
              },
            };
          }
          activeUser = { id: this.userId, is_anonymous: true };
          return {
            data: { user: activeUser, session: { user: activeUser } },
            error: null,
          };
        },
        signOut: async () => {
          activeUser = null;
          return { error: null };
        },
      },
      from: () => buildQuery(),
      rpc: async (fn: string, args: Record<string, unknown> = {}) => {
        const netErr = this.maybeNetworkError(fn);
        if (netErr) return { data: null, error: netErr };

        if (fn === 'upsert_my_profile') {
          if (this.profileRpcError) {
            return { data: null, error: this.profileRpcError };
          }
          return {
            data: {
              id: this.userId,
              isAnonymous: true,
              lastRoleHint: args.p_last_role_hint ?? 'guest_teacher',
              displayName: args.p_display_name ?? 'Guest Teacher',
              avatarEmoji: args.p_avatar_emoji ?? '🎓',
              legacyGuestTeacherId: args.p_legacy_guest_teacher_id ?? null,
              deletionPendingAt: null,
              createdAt: '2026-12-04T10:00:00.000Z',
              updatedAt: '2026-12-04T10:00:00.000Z',
            },
            error: null,
          };
        }

        if (fn === 'save_quiz') {
          if (this.validationErrorOnSave) {
            return { data: null, error: this.validationErrorOnSave };
          }
          const payload = args.p_payload as Record<string, unknown>;
          const requestedId = typeof payload.id === 'string' ? payload.id : null;
          const now = new Date(Date.now() + this.uuidSeq * 1000).toISOString();

          if (requestedId) {
            const existing = this.rows.get(requestedId);
            if (!existing) {
              return {
                data: null,
                error: { message: `Quiz ${requestedId} not found.`, code: 'P0002' },
              };
            }
            if (existing.owner_auth_id !== this.userId) {
              return {
                data: null,
                error: { message: `Not authorized to modify quiz ${requestedId}.`, code: '42501' },
              };
            }
            if (existing.deleted_at !== null) {
              return {
                data: null,
                error: {
                  message: 'Cannot update soft-deleted quiz (quiz_deleted).',
                  code: 'P0001',
                },
              };
            }
          }

          const quizId = requestedId ?? this.nextUuid('10000000');
          const row = this.buildRowFromPayload(quizId, payload, null, now);
          this.rows.set(quizId, row);
          return { data: this.rowToRpcResponse(row), error: null };
        }

        if (fn === 'import_local_quizzes') {
          const drafts = args.p_drafts as Array<Record<string, unknown>>;
          let importedCount = 0;
          let alreadyImportedCount = 0;
          let failedCount = 0;
          const mappings: Array<{
            legacyLocalId: string;
            quizId: string;
            status: 'imported' | 'already_imported';
          }> = [];
          const failures: Array<{
            index: number;
            legacyLocalId: string | null;
            sqlstate: string;
            reason: string;
          }> = [];

          drafts.forEach((draft, index) => {
            const legacyId = typeof draft.id === 'string' ? draft.id : null;
            if (!legacyId || (this.forcedFailLegacyId && legacyId === this.forcedFailLegacyId)) {
              failedCount += 1;
              failures.push({
                index,
                legacyLocalId: legacyId,
                sqlstate: '22023',
                reason: 'Quiz title or question failed validation.',
              });
              return;
            }

            const existing = Array.from(this.rows.values()).find(
              (r) => r.owner_auth_id === this.userId && r.legacy_local_id === legacyId,
            );
            if (existing) {
              alreadyImportedCount += 1;
              mappings.push({
                legacyLocalId: legacyId,
                quizId: existing.id,
                status: 'already_imported',
              });
              return;
            }

            const newId = this.nextUuid('20000000');
            const now = new Date(Date.now() + this.uuidSeq * 1000).toISOString();
            const row = this.buildRowFromPayload(newId, draft, legacyId, now);
            this.rows.set(newId, row);
            importedCount += 1;
            mappings.push({
              legacyLocalId: legacyId,
              quizId: newId,
              status: 'imported',
            });
          });

          return {
            data: {
              importedCount,
              alreadyImportedCount,
              failedCount,
              mappings,
              failures,
            },
            error: null,
          };
        }

        if (fn === 'soft_delete_quiz') {
          const targetId = String(args.p_quiz_id ?? '');
          const row = this.rows.get(targetId);
          if (!row) {
            return { data: null, error: { message: `Quiz ${targetId} not found.`, code: 'P0002' } };
          }
          if (row.owner_auth_id !== this.userId) {
            return {
              data: null,
              error: { message: `Not authorized to delete quiz ${targetId}.`, code: '42501' },
            };
          }
          if (row.deleted_at) {
            return {
              data: {
                quizId: row.id,
                status: row.status,
                deletedAt: row.deleted_at,
                alreadyDeleted: true,
              },
              error: null,
            };
          }
          const now = '2026-12-04T12:00:00.000Z';
          row.deleted_at = now;
          row.status = 'archived';
          return {
            data: {
              quizId: row.id,
              status: 'archived',
              deletedAt: now,
              alreadyDeleted: false,
            },
            error: null,
          };
        }

        return { data: null, error: { message: `Unknown RPC ${fn}` } };
      },
    };

    return client as unknown as SupabaseClient<Database>;
  }

  private buildRowFromPayload(
    quizId: string,
    payload: Record<string, unknown>,
    legacyLocalId: string | null,
    now: string,
  ): MockQuizRow {
    const rawQuestions = (payload.questions as Array<Record<string, unknown>>) ?? [];
    const existing = this.rows.get(quizId);

    return {
      id: quizId,
      owner_auth_id: this.userId,
      legacy_local_id: existing?.legacy_local_id ?? legacyLocalId,
      title: String(payload.title ?? ''),
      description: String(payload.description ?? ''),
      subject: String(payload.subject ?? ''),
      grade_level: String(payload.gradeLevel ?? 'junior_high'),
      game_mode: String(payload.gameMode ?? 'quick-quiz'),
      default_competition_mode: String(payload.competitionMode ?? 'individual'),
      status: payload.status === 'ready' ? 'ready' : 'draft',
      deleted_at: null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      quiz_questions: rawQuestions.map((q, qIdx) => {
        const qId = this.nextUuid('30000000');
        const rawOpts = (q.options as Array<Record<string, unknown>>) ?? [];
        const optMap = new Map<string, string>();
        const opts = rawOpts.map((opt, optIdx) => {
          const newOptId = this.nextUuid('40000000');
          optMap.set(String(opt.id), newOptId);
          return {
            id: newOptId,
            order_index: optIdx,
            label: String(opt.label ?? ''),
            is_correct: false,
          };
        });
        const remappedCorrect = optMap.get(String(q.correctAnswer)) ?? opts[0]?.id ?? '';
        for (const opt of opts) {
          opt.is_correct = opt.id === remappedCorrect;
        }
        return {
          id: qId,
          quiz_id: quizId,
          order_index: qIdx,
          question_type: String(q.type ?? 'multiple_choice'),
          prompt: String(q.prompt ?? ''),
          correct_answer: remappedCorrect,
          explanation: typeof q.explanation === 'string' ? q.explanation : null,
          points: Number(q.points ?? 1000),
          time_limit_seconds: Number(q.timeLimitSeconds ?? 20),
          media_url: typeof q.mediaUrl === 'string' ? q.mediaUrl : null,
          question_options: opts,
        };
      }),
    };
  }

  private rowToRpcResponse(row: MockQuizRow) {
    return {
      id: row.id,
      ownerAuthId: row.owner_auth_id,
      legacyLocalId: row.legacy_local_id,
      title: row.title,
      description: row.description,
      subject: row.subject,
      gradeLevel: row.grade_level,
      gameMode: row.game_mode,
      competitionMode: row.default_competition_mode,
      status: row.status,
      modeConfig: {},
      deletedAt: row.deleted_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      questions: row.quiz_questions.map((q) => ({
        id: q.id,
        quizId: q.quiz_id,
        orderIndex: q.order_index,
        type: q.question_type,
        prompt: q.prompt,
        correctAnswer: q.correct_answer,
        explanation: q.explanation,
        points: q.points,
        timeLimitSeconds: q.time_limit_seconds,
        mediaUrl: q.media_url,
        metadata: {},
        options: q.question_options.map((o) => ({
          id: o.id,
          orderIndex: o.order_index,
          label: o.label,
          isCorrect: o.is_correct,
          optionMetadata: {},
        })),
      })),
    };
  }
}

describe('SupabaseQuizRepository & TeacherQuizSyncService (Sprint 3C.1)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('creates a cloud quiz via save_quiz with server UUIDs and lists only owner active rows via RLS SELECT', async () => {
    const backend = new InMemorySupabaseBackend();
    const otherOwnerQuizId = '99999999-9999-4999-8999-999999999999';
    backend.rows.set(otherOwnerQuizId, {
      id: otherOwnerQuizId,
      owner_auth_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      legacy_local_id: null,
      title: 'Other Teacher Quiz',
      description: '',
      subject: 'Science',
      grade_level: 'elementary',
      game_mode: 'quick-quiz',
      default_competition_mode: 'individual',
      status: 'ready',
      deleted_at: null,
      created_at: '2026-12-04T09:00:00.000Z',
      updated_at: '2026-12-04T09:00:00.000Z',
      quiz_questions: [],
    });

    const storage = createMemoryStorage();
    const repo = new SupabaseQuizRepository({
      clientOverride: backend.createClient(),
      storageOverride: storage,
    });

    const created = await repo.createQuiz(sampleCreateInput('Algebra Basics'));
    expect(created.id).toMatch(/^10000000-/);
    expect(created.persistenceSource).toBe('cloud');
    expect(created.questions[0].id).toMatch(/^30000000-/);
    expect(created.questions[0].options[0].id).toMatch(/^40000000-/);
    expect(created.questions[0].correctAnswer).toBe(created.questions[0].options[0].id);

    const listed = await repo.listQuizzes();
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(created.id);
    expect(backend.selectSpy).toHaveBeenCalledWith(
      expect.objectContaining({ owner_auth_id: backend.userId }),
    );
  });

  it('rejects cloud quiz updates owned by another user and never overwrites unrelated quizzes', async () => {
    const backend = new InMemorySupabaseBackend();
    const foreignId = '99999999-9999-4999-8999-999999999999';
    backend.rows.set(foreignId, {
      id: foreignId,
      owner_auth_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      legacy_local_id: null,
      title: 'Locked Foreign Quiz',
      description: '',
      subject: 'Science',
      grade_level: 'elementary',
      game_mode: 'quick-quiz',
      default_competition_mode: 'individual',
      status: 'ready',
      deleted_at: null,
      created_at: '2026-12-04T09:00:00.000Z',
      updated_at: '2026-12-04T09:00:00.000Z',
      quiz_questions: [],
    });

    const repo = new SupabaseQuizRepository({
      clientOverride: backend.createClient(),
      storageOverride: createMemoryStorage(),
    });

    await expect(repo.updateQuiz(foreignId, { title: 'Hijacked Title' })).rejects.toMatchObject({
      category: 'not_found',
    });
    expect(backend.rows.get(foreignId)?.title).toBe('Locked Foreign Quiz');

    // Unmapped local ID also throws not_found rather than modifying unrelated quizzes.
    await expect(
      repo.updateQuiz('quiz_unmapped_local', { title: 'Updated Local' }),
    ).rejects.toBeInstanceOf(CloudQuizSyncError);
  });

  it('imports local drafts, persists legacyLocalId -> cloud UUID mappings, and stays idempotent on retry', async () => {
    const backend = new InMemorySupabaseBackend();
    const storage = createMemoryStorage();
    const localRepo = new LocalStorageQuizRepository(storage);
    const localQuiz: Quiz = localRepo.createQuiz(sampleCreateInput('Local Fractions'));

    const repo = new SupabaseQuizRepository({
      clientOverride: backend.createClient(),
      storageOverride: storage,
    });

    const firstImport = await repo.importLocalQuizzes([localQuiz]);
    expect(firstImport.importedCount).toBe(1);
    expect(firstImport.alreadyImportedCount).toBe(0);
    expect(firstImport.failedCount).toBe(0);
    const mappedCloudId = firstImport.mappings[0].quizId;
    expect(mappedCloudId).toMatch(/^20000000-/);

    const storedMapRaw = JSON.parse(storage.getItem(CLOUD_QUIZ_MAP_STORAGE_KEY)!) as {
      byUserId: Record<string, Record<string, string>>;
    };
    expect(storedMapRaw.byUserId[backend.userId][localQuiz.id]).toBe(mappedCloudId);

    // Retry import with the exact same local draft -> already_imported, zero duplicates.
    const retryImport = await repo.importLocalQuizzes([localQuiz]);
    expect(retryImport.importedCount).toBe(0);
    expect(retryImport.alreadyImportedCount).toBe(1);
    expect(retryImport.mappings[0].quizId).toBe(mappedCloudId);
    expect(backend.rows.size).toBe(1);

    // Subsequent edit referencing either legacy ID or cloud UUID updates the authoritative cloud row cleanly.
    const updated = await repo.updateQuiz(localQuiz.id, { title: 'Cloud Fractions V2' });
    expect(updated.id).toBe(mappedCloudId);
    expect(updated.title).toBe('Cloud Fractions V2');
    expect(backend.rows.size).toBe(1);
  });

  it('preserves failed local drafts during partial import failures without dropping local data', async () => {
    const backend = new InMemorySupabaseBackend();
    const storage = createMemoryStorage();
    const localRepo = new LocalStorageQuizRepository(storage);
    const goodLocal = localRepo.createQuiz(sampleCreateInput('Valid Local Quiz'));
    const badLocal = localRepo.createQuiz(sampleCreateInput('Bad Local Quiz'));
    backend.forcedFailLegacyId = badLocal.id;

    const service = new TeacherQuizSyncService({
      localRepo,
      clientOverride: backend.createClient(),
      storageOverride: storage,
    });

    const state = await service.loadQuizzes();
    expect(state.syncState).toBe('partial_import');
    expect(state.isCloudActive).toBe(true);
    expect(state.cloudQuizzesCount).toBe(1);
    expect(state.localOnlyQuizzesCount).toBe(1);
    expect(state.quizzes).toHaveLength(2);
    expect(state.quizzes.find((q) => q.id === badLocal.id)?.persistenceSource).toBe('local');
    const syncedGood = state.quizzes.find((q) => q.title === 'Valid Local Quiz');
    expect(syncedGood?.persistenceSource).toBe('cloud');
    expect(syncedGood?.id).not.toBe(goodLocal.id);
    // Original localStorage still retains badLocal untouched.
    expect(localRepo.getQuiz(badLocal.id)).not.toBeNull();
  });

  it('soft-deletes cloud quiz and cleans up local mapping only after server confirmation', async () => {
    const backend = new InMemorySupabaseBackend();
    const storage = createMemoryStorage();
    const localRepo = new LocalStorageQuizRepository(storage);
    const localQuiz = localRepo.createQuiz(sampleCreateInput('Quiz To Archive'));

    const service = new TeacherQuizSyncService({
      localRepo,
      clientOverride: backend.createClient(),
      storageOverride: storage,
    });

    const loaded = await service.loadQuizzes();
    expect(loaded.quizzes).toHaveLength(1);
    const cloudQuiz = loaded.quizzes[0];
    expect(cloudQuiz.id).not.toBe(localQuiz.id);

    const deleted = await service.deleteQuiz(cloudQuiz);
    expect(deleted.deleted).toBe(true);
    expect(deleted.persistence).toBe('cloud');
    expect(backend.rows.get(cloudQuiz.id)?.status).toBe('archived');
    expect(localRepo.getQuiz(localQuiz.id)).toBeNull();
  });

  it('falls back transparently to localStorage when env missing, anon disabled, profile fails, or network drops', async () => {
    const storage = createMemoryStorage();
    const localRepo = new LocalStorageQuizRepository(storage);
    localRepo.createQuiz(sampleCreateInput('Offline Preserved Quiz'));

    // 1. Missing env / null client
    const unconfiguredService = new TeacherQuizSyncService({
      localRepo,
      clientOverride: null,
      storageOverride: storage,
    });
    const unconfiguredState = await unconfiguredService.loadQuizzes();
    expect(unconfiguredState.syncState).toBe('local_fallback_unconfigured');
    expect(unconfiguredState.isCloudActive).toBe(false);
    expect(unconfiguredState.quizzes).toHaveLength(1);

    // 2. Disabled anonymous auth in dashboard
    resetProfileBootstrapCache();
    const disabledBackend = new InMemorySupabaseBackend();
    disabledBackend.anonymousDisabled = true;
    const disabledService = new TeacherQuizSyncService({
      localRepo,
      clientOverride: disabledBackend.createClient(),
      storageOverride: storage,
    });
    const disabledLoad = await disabledService.loadQuizzes();
    expect(disabledLoad.syncState).toBe('local_fallback_anon_disabled');
    expect(disabledLoad.requiredDashboardAction).toContain('Allow anonymous sign-ins');
    expect(disabledLoad.quizzes).toHaveLength(1);

    // Saving a new draft while anonymous auth is disabled MUST NOT claim cloud success
    const disabledSave = await disabledService.saveQuiz({
      input: sampleCreateInput('Saved While Disabled'),
    });
    expect(disabledSave.persistence).toBe('local_only');
    expect(disabledSave.syncState).toBe('local_fallback_anon_disabled');
    expect(disabledSave.statusTitle).toContain('Local');

    // 3. Profile bootstrap fails after auth
    resetProfileBootstrapCache();
    const profileErrBackend = new InMemorySupabaseBackend();
    profileErrBackend.profileRpcError = { message: 'Profile error', code: 'P0001' };
    const profileErrService = new TeacherQuizSyncService({
      localRepo,
      clientOverride: profileErrBackend.createClient(),
      storageOverride: storage,
    });
    const profileErrState = await profileErrService.loadQuizzes();
    expect(profileErrState.syncState).toBe('local_fallback_profile_error');
    expect(profileErrState.isCloudActive).toBe(false);

    // 4. Network connectivity drop mid-save preserves data locally and warns explicitly
    resetProfileBootstrapCache();
    const networkDropBackend = new InMemorySupabaseBackend();
    networkDropBackend.networkErrorOn.add('save_quiz');
    const offlineSaveService = new TeacherQuizSyncService({
      localRepo,
      clientOverride: networkDropBackend.createClient(),
      storageOverride: storage,
    });
    const offlineSave = await offlineSaveService.saveQuiz({
      input: sampleCreateInput('Offline Network Drop Draft'),
    });
    expect(offlineSave.persistence).toBe('local_only');
    expect(offlineSave.syncState).toBe('local_fallback_network_error');
    expect(localRepo.getQuiz(offlineSave.quiz.id)).not.toBeNull();
  });

  it('does NOT silently fall back to localStorage when save_quiz rejects with validation_error', async () => {
    const backend = new InMemorySupabaseBackend();
    backend.validationErrorOnSave = {
      message: 'Quiz title must be between 3 and 120 characters.',
      code: '22023',
    };
    const storage = createMemoryStorage();
    const localRepo = new LocalStorageQuizRepository(storage);
    const service = new TeacherQuizSyncService({
      localRepo,
      clientOverride: backend.createClient(),
      storageOverride: storage,
    });

    await expect(
      service.saveQuiz({ input: sampleCreateInput('Valid Local Title') }),
    ).rejects.toMatchObject({
      category: 'validation_error',
      sqlstate: '22023',
    });
    expect(localRepo.listQuizzes()).toHaveLength(0);
  });
});
