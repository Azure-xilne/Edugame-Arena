import type {
  CompetitionMode,
  GameMode,
  GradeLevel,
  Question,
  QuestionOption,
  QuestionType,
} from '../../game-engine/contracts';

export type QuizStatus = 'draft' | 'ready';

export type LocalQuizOwnershipStatus = 'verified_auth_user' | 'unverified_local_recovery';

/** V1 Quiz Creator supports Multiple Choice and True/False; other engine types are future-reserved. */
export type SupportedV1QuestionType = Extract<QuestionType, 'multiple_choice' | 'true_false'>;

export interface Quiz {
  id: string;
  teacherId: string;
  ownerAuthId?: string;
  ownershipStatus?: LocalQuizOwnershipStatus;
  createdInSessionId?: string;
  legacyLocalId?: string;
  persistenceSource?: 'cloud' | 'local';
  title: string;
  description: string;
  subject: string;
  gradeLevel: GradeLevel;
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  status: QuizStatus;
  questions: Question[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateQuizInput {
  teacherId?: string;
  ownerAuthId?: string;
  ownershipStatus?: LocalQuizOwnershipStatus;
  createdInSessionId?: string;
  title: string;
  description?: string;
  subject: string;
  gradeLevel: GradeLevel;
  gameMode: GameMode;
  competitionMode?: CompetitionMode;
  status?: QuizStatus;
  questions: Array<Omit<Question, 'id' | 'quizId' | 'orderIndex'> & { id?: string }>;
}

export interface UpdateQuizInput {
  ownerAuthId?: string;
  ownershipStatus?: LocalQuizOwnershipStatus;
  createdInSessionId?: string;
  title?: string;
  description?: string;
  subject?: string;
  gradeLevel?: GradeLevel;
  gameMode?: GameMode;
  competitionMode?: CompetitionMode;
  status?: QuizStatus;
  questions?: Array<Omit<Question, 'id' | 'quizId' | 'orderIndex'> & { id?: string }>;
}

export interface QuizStorageEnvelope {
  version: 1;
  quizzes: Quiz[];
}

export interface QuizListDiagnostics {
  quizzes: Quiz[];
  recoveredFromCorruption: boolean;
  droppedCorruptedEntries: number;
  errorMessage?: string;
}

export type { CompetitionMode, GameMode, GradeLevel, Question, QuestionOption, QuestionType };
