import type {
  CreateQuizInput,
  Quiz,
  QuizListDiagnostics,
  UpdateQuizInput,
} from '../../features/quizzes/types';
import type { ImportLocalQuizzesRpcResponse, SoftDeleteQuizRpcResponse } from '../supabase/types';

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
  updateQuiz(id: string, input: UpdateQuizInput): Quiz;
  duplicateQuiz(id: string): Quiz;
  deleteQuiz(id: string): boolean;
}

export interface CloudQuizRepository {
  listQuizzes(): Promise<Quiz[]>;
  getQuiz(id: string): Promise<Quiz | null>;
  createQuiz(input: CreateQuizInput): Promise<Quiz>;
  updateQuiz(id: string, input: UpdateQuizInput): Promise<Quiz>;
  duplicateQuiz(id: string): Promise<Quiz>;
  softDeleteQuiz(id: string): Promise<SoftDeleteQuizRpcResponse | null>;
  importLocalQuizzes(drafts: Quiz[]): Promise<ImportLocalQuizzesRpcResponse>;
  resolveCloudQuizId(idOrLegacyId: string): Promise<string | null>;
}
