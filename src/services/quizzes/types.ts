import type {
  CreateQuizInput,
  Quiz,
  QuizListDiagnostics,
  UpdateQuizInput,
} from '../../features/quizzes/types';
import type { ImportLocalQuizzesRpcResponse, SoftDeleteQuizRpcResponse } from '../supabase/types';

export interface LocalMutationOwnershipOptions {
  actorAuthId?: string;
  requireVerifiedOwnership?: boolean;
  allowConfirmedUnverified?: boolean;
}

/**
 * Persistence abstraction for EduGame Arena quizzes.
 * Sprint 2 uses LocalStorageQuizRepository (browser/device-local only, not cloud-synced).
 * Sprint 3C.1 introduces SupabaseQuizRepository behind CloudQuizRepository and a coordinated
 * fallback layer without breaking synchronous localStorage usage.
 */
export interface QuizRepository {
  createQuiz(input: CreateQuizInput): Quiz;
  getQuiz(id: string): Quiz | null;
  listQuizzes(): Quiz[];
  inspectQuizzes(): QuizListDiagnostics;
  updateQuiz(id: string, input: UpdateQuizInput, options?: LocalMutationOwnershipOptions): Quiz;
  duplicateQuiz(id: string, options?: LocalMutationOwnershipOptions): Quiz;
  deleteQuiz(id: string, options?: LocalMutationOwnershipOptions): boolean;
}

export interface CloudQuizRepository {
  listQuizzes(): Promise<Quiz[]>;
  getQuiz(id: string): Promise<Quiz | null>;
  createQuiz(input: CreateQuizInput): Promise<Quiz>;
  updateQuiz(id: string, input: UpdateQuizInput): Promise<Quiz>;
  duplicateQuiz(id: string): Promise<Quiz>;
  softDeleteQuiz(id: string): Promise<SoftDeleteQuizRpcResponse | null>;
  importLocalQuizzes(
    drafts: Quiz[],
    options?: { eligibleDraftIds?: Set<string> },
  ): Promise<ImportLocalQuizzesRpcResponse>;
  resolveCloudQuizId(idOrLegacyId: string): Promise<string | null>;
}
