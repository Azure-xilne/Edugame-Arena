import type {
  CreateQuizInput,
  Quiz,
  QuizListDiagnostics,
  UpdateQuizInput,
} from '../../features/quizzes/types';

/**
 * Persistence abstraction for EduGame Arena quizzes.
 * Sprint 2 uses LocalStorageQuizRepository (browser/device-local only, not cloud-synced).
 * Sprint 3 introduces a Supabase-backed implementation behind this same contract.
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
