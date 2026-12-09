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
  quarantinedDrafts?: Quiz[];
  cloudQuizzesCount: number;
  localOnlyQuizzesCount: number;
  localDiagnostics: QuizListDiagnostics;
  importSummary?: ImportLocalQuizzesRpcResponse;
  statusTitle: string;
  statusMessage: string;
  requiredDashboardAction?: string;
}

export interface QuarantinedImportResult {
  libraryState: TeacherQuizLibraryState;
  importSummary: ImportLocalQuizzesRpcResponse;
  cleanedLocalIds: string[];
  unverifiedCloudIds: string[];
}

export interface LoadedTeacherQuizResult {
  quiz: Quiz | null;
  source: 'cloud' | 'local_only' | 'missing';
  syncState: CloudSyncState;
  resolvedCloudId?: string;
  quarantinedBlocked?: boolean;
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

function isDraftVerifiedOwnedByUser(draft: Quiz, authUserId: string): boolean {
  return (
    Boolean(draft.ownerAuthId) &&
    draft.ownerAuthId === authUserId &&
    draft.ownershipStatus !== 'unverified_local_recovery'
  );
}

function isDraftForeignOwned(draft: Quiz, authUserId: string): boolean {
  return Boolean(draft.ownerAuthId) && draft.ownerAuthId !== authUserId;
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

  private async resolveActorUserIdForGuard(): Promise<{
    userId?: string;
    cloudActive: boolean;
    errorCategory?: CloudQuizErrorCategory;
  }> {
    try {
      const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
      return { userId, cloudActive: true };
    } catch (error) {
      const syncError =
        error instanceof CloudQuizSyncError
          ? error
          : new CloudQuizSyncError(
              'network_error',
              error instanceof Error ? error.message : 'Unable to resolve active teacher.',
            );
      return {
        userId: syncError.verifiedAuthUserId,
        cloudActive: false,
        errorCategory: syncError.category,
      };
    }
  }

  private cleanupVerifiedLocalDrafts(options: {
    userId: string;
    candidateDrafts: Quiz[];
    cloudQuizzes: Quiz[];
    mappings: Record<string, string>;
    failedDraftIds?: Set<string>;
    confirmedDraftIds?: Set<string>;
  }): { cleanedLocalIds: string[]; unverifiedCloudIds: string[] } {
    const cleanedLocalIds: string[] = [];
    const unverifiedCloudIds: string[] = [];

    if (!isUuid(options.userId)) {
      return { cleanedLocalIds, unverifiedCloudIds };
    }

    for (const draft of options.candidateDrafts) {
      // Gate 4: must carry verified auth ownership or explicit user confirmation.
      const hasOwnershipOrConfirmation =
        isDraftVerifiedOwnedByUser(draft, options.userId) ||
        Boolean(options.confirmedDraftIds?.has(draft.id));
      if (!hasOwnershipOrConfirmation) {
        continue;
      }

      // Gate 2: import must not have failed and must yield a valid cloud UUID mapping.
      if (options.failedDraftIds?.has(draft.id)) {
        continue;
      }
      const mappedCloudId = options.mappings[draft.id];
      if (!mappedCloudId || !isUuid(mappedCloudId)) {
        continue;
      }

      // Gate 3: re-queried RLS cloud list must confirm existence & matching owner.
      const verifiedCloudRow = options.cloudQuizzes.find(
        (cloudQuiz) =>
          cloudQuiz.id === mappedCloudId &&
          (cloudQuiz.ownerAuthId === options.userId || cloudQuiz.teacherId === options.userId),
      );
      if (!verifiedCloudRow) {
        unverifiedCloudIds.push(mappedCloudId);
        continue;
      }

      const deleted = this.localRepo.deleteQuiz(draft.id, {
        actorAuthId: options.userId,
        requireVerifiedOwnership: true,
        allowConfirmedUnverified: Boolean(options.confirmedDraftIds?.has(draft.id)),
      });
      if (deleted) {
        cleanedLocalIds.push(draft.id);
      }
    }

    return { cleanedLocalIds, unverifiedCloudIds };
  }

  async loadQuizzes(): Promise<TeacherQuizLibraryState> {
    const localDiagnostics = this.localRepo.inspectQuizzes();
    const allLocalQuizzes = markAsLocal(localDiagnostics.quizzes);
    const legacyTeacher = peekGuestTeacherProfile(this.storageOverride);

    try {
      const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
      const existingMappings = this.cloudRepo.getCachedMappingMap(userId);

      // Zero-trust rule: NEVER auto-import legacy or foreign drafts lacking verified auth ownership.
      const ownedVerifiedDrafts = allLocalQuizzes.filter((draft) =>
        isDraftVerifiedOwnedByUser(draft, userId),
      );
      const quarantinedDrafts = allLocalQuizzes.filter(
        (draft) =>
          !isDraftVerifiedOwnedByUser(draft, userId) && !isDraftForeignOwned(draft, userId),
      );
      const unmappedOwnedDrafts = ownedVerifiedDrafts.filter(
        (draft) => !existingMappings[draft.id],
      );

      let importSummary: ImportLocalQuizzesRpcResponse | undefined;
      if (unmappedOwnedDrafts.length > 0) {
        importSummary = await this.cloudRepo.importLocalQuizzes(unmappedOwnedDrafts, {
          eligibleDraftIds: new Set(unmappedOwnedDrafts.map((draft) => draft.id)),
        });
      }

      const cloudQuizzes = await this.cloudRepo.listQuizzes();
      const latestMappings = this.cloudRepo.getCachedMappingMap(userId);
      const failedDraftIds = new Set<string>(
        (importSummary?.failures ?? [])
          .map((failure) => failure.legacyLocalId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      );

      this.cleanupVerifiedLocalDrafts({
        userId,
        candidateDrafts: ownedVerifiedDrafts,
        cloudQuizzes,
        mappings: latestMappings,
        failedDraftIds,
      });

      const remainingOwnedLocalDrafts = markAsLocal(this.localRepo.listQuizzes()).filter(
        (draft) => isDraftVerifiedOwnedByUser(draft, userId) && !latestMappings[draft.id],
      );
      const combined = [...remainingOwnedLocalDrafts, ...cloudQuizzes];

      if (importSummary && importSummary.failedCount > 0) {
        return {
          syncState: 'partial_import',
          isCloudActive: true,
          authUserId: userId,
          legacyTeacherId: legacyTeacher?.teacherId,
          quizzes: combined,
          quarantinedDrafts,
          cloudQuizzesCount: cloudQuizzes.length,
          localOnlyQuizzesCount: remainingOwnedLocalDrafts.length,
          localDiagnostics,
          importSummary,
          statusTitle: 'Cloud Sync Active With Partial Import Notice',
          statusMessage: `Synced ${cloudQuizzes.length} cloud quiz(zes), but ${importSummary.failedCount} local draft(s) could not be imported and remain preserved locally.`,
        };
      }

      if (remainingOwnedLocalDrafts.length > 0) {
        return {
          syncState: 'partial_import',
          isCloudActive: true,
          authUserId: userId,
          legacyTeacherId: legacyTeacher?.teacherId,
          quizzes: combined,
          quarantinedDrafts,
          cloudQuizzesCount: cloudQuizzes.length,
          localOnlyQuizzesCount: remainingOwnedLocalDrafts.length,
          localDiagnostics,
          importSummary,
          statusTitle: 'Cloud Sync Active (Unsynced Local Drafts Present)',
          statusMessage: `${remainingOwnedLocalDrafts.length} local draft(s) could not be imported yet and remain safely in browser storage alongside ${cloudQuizzes.length} cloud quiz(zes).`,
        };
      }

      return {
        syncState: 'cloud_synced',
        isCloudActive: true,
        authUserId: userId,
        legacyTeacherId: legacyTeacher?.teacherId,
        quizzes: cloudQuizzes,
        quarantinedDrafts,
        cloudQuizzesCount: cloudQuizzes.length,
        localOnlyQuizzesCount: 0,
        localDiagnostics,
        importSummary,
        statusTitle: 'Supabase Cloud Sync Active',
        statusMessage:
          importSummary && importSummary.importedCount > 0
            ? `Imported ${importSummary.importedCount} owned local draft(s) and loaded ${cloudQuizzes.length} authoritative cloud quiz(zes).`
            : quarantinedDrafts.length > 0
              ? `Connected as authenticated teacher (${cloudQuizzes.length} cloud quiz${cloudQuizzes.length === 1 ? '' : 'zes'}). ${quarantinedDrafts.length} unverified local draft(s) are waiting in Quarantine for your explicit confirmation.`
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
      const fallbackUserId = syncError.verifiedAuthUserId;
      const visibleFallbackQuizzes = allLocalQuizzes.filter((draft) => {
        if (!draft.ownerAuthId) return true;
        return Boolean(fallbackUserId) && draft.ownerAuthId === fallbackUserId;
      });

      return {
        syncState: mapErrorCategoryToSyncState(syncError.category),
        isCloudActive: false,
        authUserId: fallbackUserId,
        legacyTeacherId: legacyTeacher?.teacherId,
        quizzes: visibleFallbackQuizzes,
        quarantinedDrafts: [],
        cloudQuizzesCount: 0,
        localOnlyQuizzesCount: visibleFallbackQuizzes.length,
        localDiagnostics,
        statusTitle: notice.title,
        statusMessage: notice.message,
        requiredDashboardAction: notice.requiredDashboardAction,
      };
    }
  }

  async importQuarantinedDraftsWithConfirmation(options: {
    draftIds: string[];
    confirmedByUser: boolean;
    targetAuthUserId: string;
  }): Promise<QuarantinedImportResult> {
    if (!options.confirmedByUser) {
      throw new Error(
        'Explicit user confirmation is required before importing quarantined local drafts.',
      );
    }

    const requestedIds = new Set(
      options.draftIds.map((id) => id.trim()).filter((id) => id.length > 0),
    );
    if (requestedIds.size === 0) {
      throw new Error('Select at least one quarantined local draft to import.');
    }

    const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
    if (userId !== options.targetAuthUserId) {
      throw new CloudQuizSyncError(
        'identity_mismatch',
        'Active teacher session changed before quarantine import was confirmed. Reload library and verify identity.',
      );
    }

    const selectedDrafts = markAsLocal(this.localRepo.listQuizzes()).filter(
      (draft) => requestedIds.has(draft.id) && !isDraftForeignOwned(draft, userId),
    );

    if (selectedDrafts.length === 0) {
      throw new Error('No eligible quarantined local drafts matched your selection.');
    }

    const confirmedIds = new Set(selectedDrafts.map((draft) => draft.id));
    const importSummary = await this.cloudRepo.importLocalQuizzes(selectedDrafts, {
      eligibleDraftIds: confirmedIds,
    });

    const cloudQuizzes = await this.cloudRepo.listQuizzes();
    const latestMappings = this.cloudRepo.getCachedMappingMap(userId);
    const failedDraftIds = new Set<string>(
      (importSummary.failures ?? [])
        .map((failure) => failure.legacyLocalId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );

    const { cleanedLocalIds, unverifiedCloudIds } = this.cleanupVerifiedLocalDrafts({
      userId,
      candidateDrafts: selectedDrafts,
      cloudQuizzes,
      mappings: latestMappings,
      failedDraftIds,
      confirmedDraftIds: confirmedIds,
    });

    const libraryState = await this.loadQuizzes();
    return {
      libraryState,
      importSummary,
      cleanedLocalIds,
      unverifiedCloudIds,
    };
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
        const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
        if (isDraftForeignOwned(localFallback, userId)) {
          return {
            quiz: null,
            source: 'missing',
            syncState: 'cloud_synced',
          };
        }
        if (!isDraftVerifiedOwnedByUser(localFallback, userId)) {
          return {
            quiz: null,
            source: 'missing',
            syncState: 'cloud_synced',
            quarantinedBlocked: true,
            warningMessage:
              'This browser-local draft is held in Quarantine with unverified ownership. Confirm ownership in Quiz Library before opening or importing it.',
          };
        }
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
        if (
          syncError.verifiedAuthUserId &&
          isDraftVerifiedOwnedByUser(localQuiz, syncError.verifiedAuthUserId)
        ) {
          return {
            quiz: { ...localQuiz, persistenceSource: 'local' },
            source: 'local_only',
            syncState,
            warningMessage: notice.message,
            requiredDashboardAction: notice.requiredDashboardAction,
          };
        }

        if (!localQuiz.ownerAuthId || localQuiz.ownershipStatus === 'unverified_local_recovery') {
          return {
            quiz: null,
            source: 'missing',
            syncState,
            quarantinedBlocked: true,
            warningMessage:
              'This unverified local draft is held in Quarantine and cannot be opened in the editor until ownership is confirmed via Quarantine Recovery.',
            requiredDashboardAction: notice.requiredDashboardAction,
          };
        }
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
          // Existing unmapped local draft: verify ownership, update local draft first, then
          // import idempotently so legacyLocalId -> server UUID mapping stays intact.
          const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
          const existingLocal = this.localRepo.getQuiz(editingId);
          if (existingLocal && isDraftForeignOwned(existingLocal, userId)) {
            throw new CloudQuizSyncError(
              'authorization_error',
              'This local draft belongs to another teacher session and cannot be imported or overwritten.',
              { verifiedAuthUserId: userId },
            );
          }
          if (existingLocal && !isDraftVerifiedOwnedByUser(existingLocal, userId)) {
            throw new CloudQuizSyncError(
              'authorization_error',
              'Quarantined local draft cannot be saved or promoted directly. Confirm ownership via Quarantine Recovery first.',
              { verifiedAuthUserId: userId },
            );
          }

          const updatedLocal = existingLocal
            ? this.localRepo.updateQuiz(
                editingId,
                {
                  ...options.input,
                  ownerAuthId: userId,
                  ownershipStatus: 'verified_auth_user',
                  createdInSessionId: userId,
                },
                { actorAuthId: userId, requireVerifiedOwnership: true },
              )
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
                verifiedAuthUserId: userId,
              });
            }
            const loaded = await this.cloudRepo.getQuiz(mapping.quizId);
            if (!loaded) {
              throw new CloudQuizSyncError(
                'not_found',
                'Imported cloud quiz could not be reloaded after mapping.',
                { verifiedAuthUserId: userId },
              );
            }
            const cloudQuizzes = await this.cloudRepo.listQuizzes();
            this.cleanupVerifiedLocalDrafts({
              userId,
              candidateDrafts: [updatedLocal],
              cloudQuizzes,
              mappings: this.cloudRepo.getCachedMappingMap(userId),
              confirmedDraftIds: new Set([updatedLocal.id]),
            });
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

      const verifiedAuthUserId = error.verifiedAuthUserId;
      const existingLocal =
        editingId && !isUuid(editingId) ? this.localRepo.getQuiz(editingId) : null;

      if (
        existingLocal &&
        existingLocal.ownerAuthId &&
        (!verifiedAuthUserId || isDraftForeignOwned(existingLocal, verifiedAuthUserId))
      ) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'This local draft belongs to another teacher session and cannot be overwritten.',
          { verifiedAuthUserId },
        );
      }

      if (
        existingLocal &&
        (!verifiedAuthUserId || !isDraftVerifiedOwnedByUser(existingLocal, verifiedAuthUserId))
      ) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'Quarantined local draft cannot be saved or promoted directly without explicit Quarantine confirmation.',
          { verifiedAuthUserId },
        );
      }

      const ownershipMetadata = {
        ownerAuthId: verifiedAuthUserId,
        ownershipStatus: (verifiedAuthUserId
          ? 'verified_auth_user'
          : 'unverified_local_recovery') as Quiz['ownershipStatus'],
        createdInSessionId: verifiedAuthUserId,
      };

      const localSaved = existingLocal
        ? this.localRepo.updateQuiz(
            editingId!,
            {
              ...options.input,
              ...ownershipMetadata,
            },
            { actorAuthId: verifiedAuthUserId, requireVerifiedOwnership: true },
          )
        : editingId && isUuid(editingId)
          ? null
          : this.localRepo.createQuiz({
              ...(options.input as CreateQuizInput),
              ...ownershipMetadata,
            });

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
    const isLocalSource = quiz.persistenceSource === 'local' || !isUuid(quiz.id);
    if (isLocalSource) {
      const actorCheck = await this.resolveActorUserIdForGuard();
      const storedLocal = !isUuid(quiz.id) ? this.localRepo.getQuiz(quiz.id) : null;
      const candidate = storedLocal ?? quiz;

      if (
        candidate.ownerAuthId &&
        (!actorCheck.userId || isDraftForeignOwned(candidate, actorCheck.userId))
      ) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'Not authorized to duplicate a local draft owned by another teacher.',
          { verifiedAuthUserId: actorCheck.userId },
        );
      }

      if (!actorCheck.userId || !isDraftVerifiedOwnedByUser(candidate, actorCheck.userId)) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'Unverified or quarantined local drafts cannot be duplicated until ownership is confirmed.',
          { verifiedAuthUserId: actorCheck.userId },
        );
      }
    }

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

      const verifiedAuthUserId = error.verifiedAuthUserId;
      const ownershipMetadata = {
        ownerAuthId: verifiedAuthUserId,
        ownershipStatus: (verifiedAuthUserId
          ? 'verified_auth_user'
          : 'unverified_local_recovery') as Quiz['ownershipStatus'],
        createdInSessionId: verifiedAuthUserId,
      };

      const notice = formatFallbackNotice(error);
      if (!isUuid(quiz.id) && this.localRepo.getQuiz(quiz.id)) {
        if (!verifiedAuthUserId) {
          throw new CloudQuizSyncError(
            'authorization_error',
            'Unverified local drafts cannot be duplicated without an active verified teacher session.',
          );
        }
        const localCopy = this.localRepo.duplicateQuiz(quiz.id, {
          actorAuthId: verifiedAuthUserId,
          requireVerifiedOwnership: true,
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

      const fallbackTeacherId = getOrCreateGuestTeacherProfile(this.storageOverride).teacherId;
      const localCopy = this.localRepo.createQuiz({
        teacherId: fallbackTeacherId,
        ...ownershipMetadata,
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
    if (quiz.persistenceSource === 'local' || !isUuid(quiz.id)) {
      const actorCheck = await this.resolveActorUserIdForGuard();
      const storedLocal = this.localRepo.getQuiz(quiz.id);
      const candidate = storedLocal ?? quiz;

      if (
        candidate.ownerAuthId &&
        (!actorCheck.userId || isDraftForeignOwned(candidate, actorCheck.userId))
      ) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'Not authorized to delete a local draft owned by another teacher.',
          { verifiedAuthUserId: actorCheck.userId },
        );
      }

      if (!actorCheck.userId || !isDraftVerifiedOwnedByUser(candidate, actorCheck.userId)) {
        throw new CloudQuizSyncError(
          'authorization_error',
          'Unverified or quarantined local drafts cannot be deleted through normal library deletion.',
          { verifiedAuthUserId: actorCheck.userId },
        );
      }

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

      const localDeleted = this.localRepo.deleteQuiz(quiz.id, {
        actorAuthId: actorCheck.userId,
        requireVerifiedOwnership: true,
      });
      return {
        deleted: localDeleted,
        persistence: 'local_only',
        syncState: actorCheck.cloudActive
          ? 'cloud_synced'
          : actorCheck.errorCategory
            ? mapErrorCategoryToSyncState(actorCheck.errorCategory)
            : 'local_fallback_unconfigured',
        statusMessage: localDeleted
          ? `Deleted local draft "${quiz.title}".`
          : 'Local draft was not found.',
      };
    }

    const { userId } = await this.cloudRepo.ensureAuthenticatedTeacher();
    const result = await this.cloudRepo.softDeleteQuiz(quiz.id);
    if (quiz.legacyLocalId) {
      const legacyDraft = this.localRepo.getQuiz(quiz.legacyLocalId);
      if (legacyDraft && !isDraftForeignOwned(legacyDraft, userId)) {
        this.localRepo.deleteQuiz(quiz.legacyLocalId, {
          actorAuthId: userId,
          allowConfirmedUnverified: true,
        });
      }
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
