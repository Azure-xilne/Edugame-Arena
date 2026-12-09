import { getOrCreateGuestTeacherProfile } from '../../features/auth/guestTeacher';
import type {
  CreateQuizInput,
  Question,
  Quiz,
  QuizListDiagnostics,
  QuizStorageEnvelope,
  UpdateQuizInput,
} from '../../features/quizzes/types';
import {
  persistedQuizSchema,
  quizDraftInputSchema,
  quizStorageEnvelopeSchema,
} from '../../schemas/quiz';
import type { LocalMutationOwnershipOptions, QuizRepository } from './types';

export const QUIZ_STORAGE_KEY = 'edugame_arena_quizzes_v1';
export const QUIZ_STORAGE_VERSION = 1 as const;

let fallbackIdCounter = 0;

export function generateStableId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackIdCounter}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function getDefaultStorage(): Storage | null {
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    return window.localStorage;
  }
  return null;
}

function normalizeQuestions(
  quizId: string,
  rawQuestions: Array<Omit<Question, 'id' | 'quizId' | 'orderIndex'> & { id?: string }>,
): Question[] {
  return rawQuestions.map((question, index) => {
    const questionId =
      typeof question.id === 'string' && question.id.trim().length > 0
        ? question.id
        : generateStableId('q');

    const normalizedOptions = question.options.map((opt) => ({
      id: opt.id,
      label: opt.label.trim(),
      isCorrect: opt.id === question.correctAnswer,
    }));

    return {
      ...question,
      id: questionId,
      quizId,
      orderIndex: index,
      prompt: question.prompt.trim(),
      options: normalizedOptions,
      explanation: question.explanation?.trim() || undefined,
    };
  });
}

function sortQuizzesByUpdatedDesc(quizzes: Quiz[]): Quiz[] {
  return [...quizzes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Browser-local quiz persistence for Sprint 2.
 * Drafts stored here are device/browser-specific and are NOT cloud-synchronized.
 */
export class LocalStorageQuizRepository implements QuizRepository {
  private readonly storageOverride?: Storage;

  constructor(storage?: Storage) {
    this.storageOverride = storage;
  }

  private getStorage(): Storage {
    const store = this.storageOverride ?? getDefaultStorage();
    if (!store) {
      throw new Error('Browser localStorage is unavailable in this environment.');
    }
    return store;
  }

  private readEnvelopeDiagnostics(): QuizListDiagnostics {
    const store = this.storageOverride ?? getDefaultStorage();
    if (!store) {
      return {
        quizzes: [],
        recoveredFromCorruption: false,
        droppedCorruptedEntries: 0,
        errorMessage: 'Browser localStorage is unavailable; quizzes cannot be saved locally.',
      };
    }

    let raw: string | null;
    try {
      raw = store.getItem(QUIZ_STORAGE_KEY);
    } catch {
      return {
        quizzes: [],
        recoveredFromCorruption: true,
        droppedCorruptedEntries: 0,
        errorMessage: 'Unable to read from browser localStorage.',
      };
    }

    if (!raw) {
      return {
        quizzes: [],
        recoveredFromCorruption: false,
        droppedCorruptedEntries: 0,
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return {
        quizzes: [],
        recoveredFromCorruption: true,
        droppedCorruptedEntries: 0,
        errorMessage:
          'Saved quiz storage contained invalid JSON and was safely recovered to an empty list.',
      };
    }

    const envelopeCheck = quizStorageEnvelopeSchema.safeParse(parsedJson);
    if (!envelopeCheck.success) {
      return {
        quizzes: [],
        recoveredFromCorruption: true,
        droppedCorruptedEntries: 0,
        errorMessage:
          'Saved quiz storage format was unrecognized or corrupted and was safely bypassed.',
      };
    }

    const validQuizzes: Quiz[] = [];
    let droppedCorruptedEntries = 0;

    for (const candidate of envelopeCheck.data.quizzes) {
      const parsedQuiz = persistedQuizSchema.safeParse(candidate);
      if (parsedQuiz.success) {
        validQuizzes.push(parsedQuiz.data as Quiz);
      } else {
        droppedCorruptedEntries += 1;
      }
    }

    return {
      quizzes: sortQuizzesByUpdatedDesc(validQuizzes),
      recoveredFromCorruption: droppedCorruptedEntries > 0,
      droppedCorruptedEntries,
      errorMessage:
        droppedCorruptedEntries > 0
          ? `${droppedCorruptedEntries} corrupted draft entry(ies) could not be loaded and were skipped safely.`
          : undefined,
    };
  }

  private writeQuizzes(quizzes: Quiz[]): void {
    const store = this.getStorage();
    const envelope: QuizStorageEnvelope = {
      version: QUIZ_STORAGE_VERSION,
      quizzes: sortQuizzesByUpdatedDesc(quizzes),
    };
    store.setItem(QUIZ_STORAGE_KEY, JSON.stringify(envelope));
  }

  inspectQuizzes(): QuizListDiagnostics {
    return this.readEnvelopeDiagnostics();
  }

  listQuizzes(): Quiz[] {
    return this.readEnvelopeDiagnostics().quizzes;
  }

  getQuiz(id: string): Quiz | null {
    const quizzes = this.listQuizzes();
    return quizzes.find((quiz) => quiz.id === id) ?? null;
  }

  private assertMutationOwnership(target: Quiz, options?: LocalMutationOwnershipOptions): void {
    if (!options) return;

    const actor = options.actorAuthId?.trim();
    if (target.ownerAuthId) {
      if (!actor || target.ownerAuthId !== actor) {
        throw new Error('Not authorized: local quiz draft is owned by another teacher.');
      }
      if (
        options.requireVerifiedOwnership &&
        target.ownershipStatus === 'unverified_local_recovery' &&
        !options.allowConfirmedUnverified
      ) {
        throw new Error(
          'Not authorized: unverified or quarantined local quiz draft cannot be mutated without explicit Quarantine confirmation.',
        );
      }
      return;
    }

    if (options.requireVerifiedOwnership && !options.allowConfirmedUnverified) {
      throw new Error(
        'Not authorized: unverified or quarantined local quiz draft cannot be mutated without explicit Quarantine confirmation.',
      );
    }
  }

  createQuiz(input: CreateQuizInput): Quiz {
    const quizId = generateStableId('quiz');
    const nowIso = new Date().toISOString();
    const teacherId =
      input.teacherId?.trim() || getOrCreateGuestTeacherProfile(this.storageOverride).teacherId;

    const normalizedQuestions = normalizeQuestions(quizId, input.questions);
    const validatedDraft = quizDraftInputSchema.parse({
      title: input.title,
      description: input.description ?? '',
      subject: input.subject,
      gradeLevel: input.gradeLevel,
      gameMode: input.gameMode,
      competitionMode: input.competitionMode ?? 'individual',
      status: input.status ?? 'draft',
      questions: normalizedQuestions,
    });

    const ownerAuthId = input.ownerAuthId?.trim() || undefined;
    const ownershipStatus =
      input.ownershipStatus ?? (ownerAuthId ? 'verified_auth_user' : 'unverified_local_recovery');
    const createdInSessionId = input.createdInSessionId?.trim() || ownerAuthId || undefined;

    const newQuiz: Quiz = persistedQuizSchema.parse({
      ...validatedDraft,
      id: quizId,
      teacherId,
      ...(ownerAuthId ? { ownerAuthId } : {}),
      ownershipStatus,
      ...(createdInSessionId ? { createdInSessionId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    }) as Quiz;

    const existing = this.listQuizzes();
    this.writeQuizzes([newQuiz, ...existing]);
    return newQuiz;
  }

  updateQuiz(id: string, input: UpdateQuizInput, options?: LocalMutationOwnershipOptions): Quiz {
    const existing = this.listQuizzes();
    const index = existing.findIndex((quiz) => quiz.id === id);
    if (index === -1) {
      throw new Error(`Quiz with ID "${id}" was not found.`);
    }

    const current = existing[index];
    this.assertMutationOwnership(current, options);
    const nextQuestions = input.questions
      ? normalizeQuestions(current.id, input.questions)
      : current.questions;

    const validatedDraft = quizDraftInputSchema.parse({
      title: input.title ?? current.title,
      description: input.description ?? current.description,
      subject: input.subject ?? current.subject,
      gradeLevel: input.gradeLevel ?? current.gradeLevel,
      gameMode: input.gameMode ?? current.gameMode,
      competitionMode: input.competitionMode ?? current.competitionMode,
      status: input.status ?? current.status,
      questions: nextQuestions,
    });

    const nextOwnerAuthId = input.ownerAuthId?.trim() || current.ownerAuthId;
    const nextOwnershipStatus = input.ownershipStatus ?? current.ownershipStatus;
    const nextCreatedInSessionId = input.createdInSessionId?.trim() || current.createdInSessionId;

    const updatedQuiz: Quiz = persistedQuizSchema.parse({
      ...validatedDraft,
      id: current.id,
      teacherId: current.teacherId,
      ...(nextOwnerAuthId ? { ownerAuthId: nextOwnerAuthId } : {}),
      ...(nextOwnershipStatus ? { ownershipStatus: nextOwnershipStatus } : {}),
      ...(nextCreatedInSessionId ? { createdInSessionId: nextCreatedInSessionId } : {}),
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    }) as Quiz;

    const nextList = [...existing];
    nextList[index] = updatedQuiz;
    this.writeQuizzes(nextList);
    return updatedQuiz;
  }

  duplicateQuiz(id: string, options?: LocalMutationOwnershipOptions): Quiz {
    const source = this.getQuiz(id);
    if (!source) {
      throw new Error(`Cannot duplicate missing quiz "${id}".`);
    }
    this.assertMutationOwnership(source, options);

    const copyQuizId = generateStableId('quiz');
    const nowIso = new Date().toISOString();

    const clonedQuestions: Question[] = source.questions.map((question, index) => ({
      ...question,
      id: generateStableId('q'),
      quizId: copyQuizId,
      orderIndex: index,
      options: question.options.map((opt) => ({ ...opt })),
    }));

    const copyTitle = source.title.endsWith('(Copy)')
      ? `${source.title} 2`.slice(0, 120)
      : `${source.title} (Copy)`.slice(0, 120);

    const duplicated: Quiz = persistedQuizSchema.parse({
      ...source,
      id: copyQuizId,
      title: copyTitle,
      status: 'draft',
      questions: clonedQuestions,
      createdAt: nowIso,
      updatedAt: nowIso,
    }) as Quiz;

    const existing = this.listQuizzes();
    this.writeQuizzes([duplicated, ...existing]);
    return duplicated;
  }

  deleteQuiz(id: string, options?: LocalMutationOwnershipOptions): boolean {
    const existing = this.listQuizzes();
    const target = existing.find((quiz) => quiz.id === id);
    if (!target) {
      return false;
    }
    this.assertMutationOwnership(target, options);

    const filtered = existing.filter((quiz) => quiz.id !== id);
    this.writeQuizzes(filtered);
    return true;
  }
}

export const quizRepository: QuizRepository = new LocalStorageQuizRepository();
