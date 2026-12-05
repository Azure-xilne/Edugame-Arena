import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getOrCreateGuestTeacherProfile,
  peekGuestTeacherProfile,
} from '../../features/auth/guestTeacher';
import type {
  CreateQuizInput,
  Quiz,
  QuizListDiagnostics,
  UpdateQuizInput,
} from '../../features/quizzes/types';
import type { Database, ImportLocalQuizzesRpcResponse } from '../supabase/types';
import {
  LocalStorageQuizRepository,
  quizRepository as defaultLocalRepository,
} from './localStorageQuizRepository';
import {
  CloudQuizSyncError,
  SupabaseQuizRepository,
  isUuid,
  type CloudQuizErrorCategory,
} from './supabaseQuizRepository';
import type { QuizRepository } from './types';

export type CloudSyncState =
  | 'cloud_synced'
  | 'partial_import'
  | 'local_fallback_unconfigured'
  | 'local_fallback_anon_disabled'
  | 'local_fallback_session_expired'
  | 'local_fallback_identity_mismatch'
  | 'local_fallback_profile_error'
  | 'local_fallback_network_error';

export interface TeacherQuizLibraryState {
  syncState: CloudSyncState;
  isCloudActive: boolean;
  authUserId?: string;
  legacyTeacherId?: string;
  quizzes: Quiz[];
  cloudQuizzesCount: number;
  localOnlyQuizzesCount: number;
  localDiagnostics: QuizListDiagnostics;
  importSummary?: ImportLocalQuizzesRpcResponse;
  statusTitle: string;
  statusMessage: string;
  requiredDashboardAction?: string;
}

export interface LoadedTeacherQuizResult {
  quiz: Quiz | null;
  source: 'cloud' | 'local_only' | 'missing';
  syncState: CloudSyncState;
  resolvedCloudId?: string;
  warningMessage?: string;
  requiredDashboardAction?: string;
}

export interface SaveTeacherQuizResult {
  quiz: Quiz;
  persistence: 'cloud' | 'local_only';
  syncState: CloudSyncState;
  statusTitle: string;
  statusMessage: string;
  requiredDashboardAction?: string;
}

export interface DeleteTeacherQuizResult {
  deleted: boolean;
  persistence: 'cloud' | 'local_only';
  syncState: CloudSyncState;
  statusMessage: string;
}

function mapErrorCategoryToSyncState(category: CloudQuizErrorCategory): CloudSyncState {
  switch (category) {
    case 'unconfigured':
      return 'local_fallback_unconfigured';
    case 'disabled_in_dashboard':
      return 'local_fallback_anon_disabled';
    case 'session_expired':
      return 'local_fallback_session_expired';
    case 'identity_mismatch':
      return 'local_fallback_identity_mismatch';
    case 'network_error':
      return 'local_fallback_network_error';
    default:
      return 'local_fallback_profile_error';
  }
}

function isFallbackEligibleError(category: CloudQuizErrorCategory): boolean {
  return (
    category === 'unconfigured' ||
    category === 'disabled_in_dashboard' ||
    category === 'session_expired' ||
    category === 'identity_mismatch' ||
    category === 'network_error' ||
    category === 'profile_bootstrap_failed'
  );
}

function formatFallbackNotice(error: CloudQuizSyncError): {
  title: string;
  message: string;
  requiredDashboardAction?: string;
} {
  switch (error.category) {
    case 'unconfigured':
      return {
        title: 'Local Draft Persistence Active (Supabase Not Configured)',
        message:
          'Supabase environment variables are missing. Quizzes are stored in browser localStorage only and are not synced to the cloud.',
      };
    case 'disabled_in_dashboard':
      return {
        title: 'Cloud Sync Blocked: Anonymous Sign-Ins Disabled',
        message:
          'Supabase Anonymous Sign-Ins are currently disabled on this project. Using browser localStorage only until enabled or authenticated.',
        requiredDashboardAction: error.requiredDashboardAction,
      };
    case 'session_expired':
      return {
        title: 'Supabase Session Expired (Local Fallback)',
        message:
          'Your cloud session expired. Cloud mutations are paused; existing local browser drafts remain available.',
      };
    case 'identity_mismatch':
      return {
        title: 'Identity Verification Notice (Local Fallback)',
        message: error.message,
      };
    case 'network_error':
      return {
        title: 'Cloud Connectivity Lost (Offline Fallback)',
        message:
          'Unable to reach Supabase right now. Your browser-local quiz drafts remain preserved.',
      };
    default:
      return {
        title: 'Cloud Profile Bootstrap Failed (Local Fallback)',
        message: `Authentication succeeded or attempted, but profile synchronization failed (${error.message}). Operating with local drafts only.`,
      };
  }
}

function markAsLocal(quizzes: Quiz[]): Quiz[] {
  return quizzes.map((quiz) => ({
    ...quiz,
    persistenceSource: 'local',
  }));
}

export interface TeacherQuizSyncServiceOptions {
  localRepo?: QuizRepository;
  cloudRepo?: SupabaseQuizRepository;
  clientOverride?: SupabaseClient<Database> | null;
  storageOverride?: Storage;
}

/**
 * Coordinates cloud-first quiz operations via SupabaseQuizRepository with safe, explicit
 * fallback to LocalStorageQuizRepository when Supabase is unavailable or offline.
 */
export class TeacherQuizSyncService {
  private readonly localRepo: QuizRepository;
  private readonly cloudRepo: SupabaseQuizRepository;
  private readonly storageOverride?: Storage;

  constructor(options: TeacherQuizSyncServiceOptions = {}) {
    this.storageOverride = options.storageOverride;
    this.localRepo =
      options.localRepo ??
      (options.storageOverride
        ? new LocalStorageQuizRepository(options.storageOverride)
        : defaultLocalRepository);
    this.cloudRepo =
      options.cloudRepo ??
      new SupabaseQuizRepository({
        clientOverride: options.clientOverride,
        storageOverride: options.storageOverride,
      });
  }

  async loadQuizzes(): Promise<TeacherQuizLibraryState> {
    const localDiagnostics = this.localRepo.inspectQuizzes();
    const localQuizzes = markAsLocal(localDiagnostics.quizzes);
    const legacyTeacher = peekGuestTeacherProfile(this.storageOverride);

    try {
      const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
      const existingMappings = this.cloudRepo.getCachedMappingMap(userId);
      const unmappedLocalDrafts = localQuizzes.filter((draft) => !existingMappings[draft.id]);

      let importSummary: ImportLocalQuizzesRpcResponse | undefined;
      if (unmappedLocalDrafts.length > 0) {
        importSummary = await this.cloudRepo.importLocalQuizzes(unmappedLocalDrafts);
      }

      const cloudQuizzes = await this.cloudRepo.listQuizzes();
      const latestMappings = this.cloudRepo.getCachedMappingMap(userId);
      const remainingLocalOnly = localQuizzes.filter((draft) => !latestMappings[draft.id]);
      const combined = [...remainingLocalOnly, ...cloudQuizzes];

      if (importSummary && importSummary.failedCount > 0) {
        return {
          syncState: 'partial_import',
          isCloudActive: true,
          authUserId: userId,
          legacyTeacherId: legacyTeacher?.teacherId,
          quizzes: combined,
          cloudQuizzesCount: cloudQuizzes.length,
          localOnlyQuizzesCount: remainingLocalOnly.length,
          localDiagnostics,
          importSummary,
          statusTitle: 'Cloud Sync Active With Partial Import Notice',
          statusMessage: `Synced ${cloudQuizzes.length} cloud quiz(zes), but ${importSummary.failedCount} local draft(s) could not be imported and remain preserved locally.`,
        };
      }

      if (remainingLocalOnly.length > 0) {
        return {
          syncState: 'partial_import',
          isCloudActive: true,
          authUserId: userId,
          legacyTeacherId: legacyTeacher?.teacherId,
          quizzes: combined,
          cloudQuizzesCount: cloudQuizzes.length,
          localOnlyQuizzesCount: remainingLocalOnly.length,
          localDiagnostics,
          importSummary,
          statusTitle: 'Cloud Sync Active (Unsynced Local Drafts Present)',
          statusMessage: `${remainingLocalOnly.length} local draft(s) could not be imported yet and remain safely in browser storage alongside ${cloudQuizzes.length} cloud quiz(zes).`,
        };
      }

      return {
        syncState: 'cloud_synced',
        isCloudActive: true,
        authUserId: userId,
        legacyTeacherId: legacyTeacher?.teacherId,
        quizzes: cloudQuizzes,
        cloudQuizzesCount: cloudQuizzes.length,
        localOnlyQuizzesCount: 0,
        localDiagnostics,
        importSummary,
        statusTitle: 'Supabase Cloud Sync Active',
        statusMessage:
          importSummary && importSummary.importedCount > 0
            ? `Imported ${importSummary.importedCount} local draft(s) and loaded ${cloudQuizzes.length} authoritative cloud quiz(zes).`
            : `Connected as authenticated teacher (${cloudQuizzes.length} cloud quiz${cloudQuizzes.length === 1 ? '' : 'zes'}).`,
      };
    } catch (error) {
      const syncError =
        error instanceof CloudQuizSyncError
          ? error
          : new CloudQuizSyncError(
              'network_error',
              error instanceof Error ? error.message : 'Cloud quiz sync failed.',
            );
      const notice = formatFallbackNotice(syncError);

      return {
        syncState: mapErrorCategoryToSyncState(syncError.category),
        isCloudActive: false,
        legacyTeacherId: legacyTeacher?.teacherId,
        quizzes: localQuizzes,
        cloudQuizzesCount: 0,
        localOnlyQuizzesCount: localQuizzes.length,
        localDiagnostics,
        statusTitle: notice.title,
        statusMessage: notice.message,
        requiredDashboardAction: notice.requiredDashboardAction,
      };
    }
  }

  async loadQuizForEditor(idOrLegacyId: string): Promise<LoadedTeacherQuizResult> {
    try {
      const cloudQuiz = await this.cloudRepo.getQuiz(idOrLegacyId);
      if (cloudQuiz) {
        return {
          quiz: cloudQuiz,
          source: 'cloud',
          syncState: 'cloud_synced',
          resolvedCloudId: cloudQuiz.id,
        };
      }

      const localFallback = this.localRepo.getQuiz(idOrLegacyId);
      if (localFallback) {
        return {
          quiz: { ...localFallback, persistenceSource: 'local' },
          source: 'local_only',
          syncState: 'partial_import',
          warningMessage:
            'This draft currently exists in browser localStorage only and has not been imported to cloud yet.',
        };
      }

      return {
        quiz: null,
        source: 'missing',
        syncState: 'cloud_synced',
      };
    } catch (error) {
      const syncError =
        error instanceof CloudQuizSyncError
          ? error
          : new CloudQuizSyncError(
              'network_error',
              error instanceof Error ? error.message : 'Unable to fetch cloud quiz.',
            );

      const syncState = mapErrorCategoryToSyncState(syncError.category);
      const notice = formatFallbackNotice(syncError);
      const localQuiz = this.localRepo.getQuiz(idOrLegacyId);

      if (localQuiz) {
        return {
          quiz: { ...localQuiz, persistenceSource: 'local' },
          source: 'local_only',
          syncState,
          warningMessage: notice.message,
          requiredDashboardAction: notice.requiredDashboardAction,
        };
      }

      return {
        quiz: null,
        source: 'missing',
        syncState,
        warningMessage: notice.message,
        requiredDashboardAction: notice.requiredDashboardAction,
      };
    }
  }

  async saveQuiz(options: {
    editingQuizId?: string | null;
    input: CreateQuizInput | UpdateQuizInput;
  }): Promise<SaveTeacherQuizResult> {
    const editingId = options.editingQuizId?.trim() || null;

    try {
      let savedCloudQuiz: Quiz;

      if (!editingId) {
        savedCloudQuiz = await this.cloudRepo.createQuiz(options.input as CreateQuizInput);
      } else if (isUuid(editingId)) {
        savedCloudQuiz = await this.cloudRepo.updateQuiz(editingId, options.input);
      } else {
        const mappedCloudId = await this.cloudRepo.resolveCloudQuizId(editingId);
        if (mappedCloudId) {
          savedCloudQuiz = await this.cloudRepo.updateQuiz(mappedCloudId, options.input);
        } else {
          // Existing unmapped local draft: update local draft first, then import idempotently
          // so legacyLocalId -> server UUID mapping is preserved without creating duplicates.
          const updatedLocal = this.localRepo.getQuiz(editingId)
            ? this.localRepo.updateQuiz(editingId, options.input)
            : null;
          if (updatedLocal) {
            const importResult = await this.cloudRepo.importLocalQuizzes([updatedLocal]);
            const mapping = importResult.mappings.find((m) => m.legacyLocalId === editingId);
            if (!mapping) {
              const reason =
                importResult.failures[0]?.reason ??
                'Failed to synchronize local quiz draft to Supabase.';
              throw new CloudQuizSyncError('validation_error', reason, {
                sqlstate: importResult.failures[0]?.sqlstate,
              });
            }
            const loaded = await this.cloudRepo.getQuiz(mapping.quizId);
            if (!loaded) {
              throw new CloudQuizSyncError(
                'not_found',
                'Imported cloud quiz could not be reloaded after mapping.',
              );
            }
            savedCloudQuiz = loaded;
          } else {
            savedCloudQuiz = await this.cloudRepo.createQuiz(options.input as CreateQuizInput);
          }
        }
      }

      return {
        quiz: savedCloudQuiz,
        persistence: 'cloud',
        syncState: 'cloud_synced',
        statusTitle: 'Saved to Supabase Cloud',
        statusMessage: `Synced with authoritative cloud UUID ${savedCloudQuiz.id}.`,
      };
    } catch (error) {
      if (!(error instanceof CloudQuizSyncError) || !isFallbackEligibleError(error.category)) {
        throw error;
      }

      const localSaved =
        editingId && !isUuid(editingId) && this.localRepo.getQuiz(editingId)
          ? this.localRepo.updateQuiz(editingId, options.input)
          : editingId && isUuid(editingId)
            ? null
            : this.localRepo.createQuiz(options.input as CreateQuizInput);

      if (!localSaved) {
        throw new CloudQuizSyncError(
          error.category,
          `Unable to save updates to cloud quiz (${error.message}). Local drafts were preserved untouched.`,
          {
            sqlstate: error.sqlstate,
            requiredDashboardAction: error.requiredDashboardAction,
          },
        );
      }

      const notice = formatFallbackNotice(error);
      return {
        quiz: { ...localSaved, persistenceSource: 'local' },
        persistence: 'local_only',
        syncState: mapErrorCategoryToSyncState(error.category),
        statusTitle: 'Saved Locally Only (Not Synced to Cloud)',
        statusMessage: notice.message,
        requiredDashboardAction: notice.requiredDashboardAction,
      };
    }
  }

  async duplicateQuiz(quiz: Quiz): Promise<SaveTeacherQuizResult> {
    try {
      const resolvedCloudId = await this.cloudRepo.resolveCloudQuizId(quiz.id);
      if (resolvedCloudId) {
        const copy = await this.cloudRepo.duplicateQuiz(resolvedCloudId);
        return {
          quiz: copy,
          persistence: 'cloud',
          syncState: 'cloud_synced',
          statusTitle: 'Duplicated in Cloud Library',
          statusMessage: `Created new cloud draft "${copy.title}".`,
        };
      }

      const cloudCopy = await this.cloudRepo.createQuiz({
        title: quiz.title.endsWith('(Copy)')
          ? `${quiz.title} 2`.slice(0, 120)
          : `${quiz.title} (Copy)`.slice(0, 120),
        description: quiz.description,
        subject: quiz.subject,
        gradeLevel: quiz.gradeLevel,
        gameMode: quiz.gameMode,
        competitionMode: quiz.competitionMode,
        status: 'draft',
        questions: quiz.questions.map((q) => ({
          type: q.type,
          prompt: q.prompt,
          options: q.options,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
          timeLimitSeconds: q.timeLimitSeconds,
          mediaUrl: q.mediaUrl,
        })),
      });

      return {
        quiz: cloudCopy,
        persistence: 'cloud',
        syncState: 'cloud_synced',
        statusTitle: 'Duplicated in Cloud Library',
        statusMessage: `Created new cloud draft "${cloudCopy.title}".`,
      };
    } catch (error) {
      if (!(error instanceof CloudQuizSyncError) || !isFallbackEligibleError(error.category)) {
        throw error;
      }

      const notice = formatFallbackNotice(error);
      if (!isUuid(quiz.id) && this.localRepo.getQuiz(quiz.id)) {
        const localCopy = this.localRepo.duplicateQuiz(quiz.id);
        return {
          quiz: { ...localCopy, persistenceSource: 'local' },
          persistence: 'local_only',
          syncState: mapErrorCategoryToSyncState(error.category),
          statusTitle: 'Duplicated Locally Only (Not Synced to Cloud)',
          statusMessage: notice.message,
          requiredDashboardAction: notice.requiredDashboardAction,
        };
      }

      const fallbackTeacherId = getOrCreateGuestTeacherProfile(this.storageOverride).teacherId;
      const localCopy = this.localRepo.createQuiz({
        teacherId: fallbackTeacherId,
        title: quiz.title.endsWith('(Copy)')
          ? `${quiz.title} 2`.slice(0, 120)
          : `${quiz.title} (Copy)`.slice(0, 120),
        description: quiz.description,
        subject: quiz.subject,
        gradeLevel: quiz.gradeLevel,
        gameMode: quiz.gameMode,
        competitionMode: quiz.competitionMode,
        status: 'draft',
        questions: quiz.questions.map((q) => ({
          type: q.type,
          prompt: q.prompt,
          options: q.options,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
          timeLimitSeconds: q.timeLimitSeconds,
          mediaUrl: q.mediaUrl,
        })),
      });

      return {
        quiz: { ...localCopy, persistenceSource: 'local' },
        persistence: 'local_only',
        syncState: mapErrorCategoryToSyncState(error.category),
        statusTitle: 'Duplicated Locally Only (Not Synced to Cloud)',
        statusMessage: notice.message,
        requiredDashboardAction: notice.requiredDashboardAction,
      };
    }
  }

  async deleteQuiz(quiz: Quiz): Promise<DeleteTeacherQuizResult> {
    if (quiz.persistenceSource === 'local' && !isUuid(quiz.id)) {
      try {
        const mappedCloudId = await this.cloudRepo.resolveCloudQuizId(quiz.id);
        if (mappedCloudId) {
          await this.cloudRepo.softDeleteQuiz(mappedCloudId);
        }
      } catch (error) {
        if (!(error instanceof CloudQuizSyncError) || !isFallbackEligibleError(error.category)) {
          throw error;
        }
      }

      const localDeleted = this.localRepo.deleteQuiz(quiz.id);
      return {
        deleted: localDeleted,
        persistence: 'local_only',
        syncState: 'local_fallback_unconfigured',
        statusMessage: localDeleted
          ? `Deleted local draft "${quiz.title}".`
          : 'Local draft was not found.',
      };
    }

    const result = await this.cloudRepo.softDeleteQuiz(quiz.id);
    if (quiz.legacyLocalId) {
      this.localRepo.deleteQuiz(quiz.legacyLocalId);
    }

    return {
      deleted: Boolean(result),
      persistence: 'cloud',
      syncState: 'cloud_synced',
      statusMessage: result
        ? `Archived "${quiz.title}" in Supabase cloud library.`
        : 'Quiz could not be found in cloud library.',
    };
  }
}

export const teacherQuizSyncService = new TeacherQuizSyncService();
