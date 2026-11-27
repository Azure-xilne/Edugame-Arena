import { describe, expect, it } from 'vitest';
import {
  LocalStorageQuizRepository,
  QUIZ_STORAGE_KEY,
  QUIZ_STORAGE_VERSION,
} from './localStorageQuizRepository';
import type { CreateQuizInput } from '../../features/quizzes/types';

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

function makeSampleQuizInput(title = 'Fractions Sprint'): CreateQuizInput {
  return {
    title,
    description: 'Grade 6 math practice',
    subject: 'Mathematics',
    gradeLevel: 'elementary',
    gameMode: 'quick-quiz',
    competitionMode: 'individual',
    status: 'draft',
    questions: [
      {
        type: 'multiple_choice',
        prompt: 'What is 1/2 + 1/2?',
        options: [
          { id: 'a', label: '1', isCorrect: true },
          { id: 'b', label: '2', isCorrect: false },
        ],
        correctAnswer: 'a',
        points: 1000,
        timeLimitSeconds: 20,
      },
    ],
  };
}

describe('LocalStorageQuizRepository', () => {
  it('creates, retrieves, and lists quizzes with versioned envelope', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageQuizRepository(storage);

    const created = repo.createQuiz(makeSampleQuizInput());
    expect(created.id).toMatch(/^quiz_/);
    expect(created.teacherId).toMatch(/^gt_/);
    expect(created.questions[0].quizId).toBe(created.id);
    expect(created.questions[0].orderIndex).toBe(0);

    const fetched = repo.getQuiz(created.id);
    expect(fetched?.title).toBe('Fractions Sprint');
    expect(repo.listQuizzes()).toHaveLength(1);

    const raw = JSON.parse(storage.getItem(QUIZ_STORAGE_KEY)!) as { version: number };
    expect(raw.version).toBe(QUIZ_STORAGE_VERSION);
  });

  it('updates a quiz while preserving createdAt and updating updatedAt', async () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageQuizRepository(storage);
    const created = repo.createQuiz(makeSampleQuizInput());

    await new Promise((resolve) => setTimeout(resolve, 10));

    const updated = repo.updateQuiz(created.id, {
      title: 'Fractions Mastery',
      status: 'ready',
    });

    expect(updated.id).toBe(created.id);
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).not.toBe(created.updatedAt);
    expect(updated.title).toBe('Fractions Mastery');
    expect(updated.status).toBe('ready');
  });

  it('duplicates a quiz with new IDs and resets status to draft', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageQuizRepository(storage);
    const created = repo.createQuiz({ ...makeSampleQuizInput(), status: 'ready' });

    const copy = repo.duplicateQuiz(created.id);
    expect(copy.id).not.toBe(created.id);
    expect(copy.title).toBe('Fractions Sprint (Copy)');
    expect(copy.status).toBe('draft');
    expect(copy.questions[0].id).not.toBe(created.questions[0].id);
    expect(copy.questions[0].quizId).toBe(copy.id);
    expect(repo.listQuizzes()).toHaveLength(2);
  });

  it('deletes an existing quiz and returns false for unknown IDs', () => {
    const storage = createMemoryStorage();
    const repo = new LocalStorageQuizRepository(storage);
    const created = repo.createQuiz(makeSampleQuizInput());

    expect(repo.deleteQuiz(created.id)).toBe(true);
    expect(repo.getQuiz(created.id)).toBeNull();
    expect(repo.deleteQuiz('non_existent')).toBe(false);
  });

  it('recovers safely from malformed JSON and partially corrupted storage entries', () => {
    const brokenJsonStorage = createMemoryStorage({
      [QUIZ_STORAGE_KEY]: '{not-valid-json',
    });
    const brokenRepo = new LocalStorageQuizRepository(brokenJsonStorage);
    const brokenDiag = brokenRepo.inspectQuizzes();
    expect(brokenDiag.quizzes).toEqual([]);
    expect(brokenDiag.recoveredFromCorruption).toBe(true);
    expect(brokenDiag.errorMessage).toBeDefined();

    const validStorage = createMemoryStorage();
    const seedRepo = new LocalStorageQuizRepository(validStorage);
    const validQuiz = seedRepo.createQuiz(makeSampleQuizInput('Valid Quiz'));
    const envelope = JSON.parse(validStorage.getItem(QUIZ_STORAGE_KEY)!) as {
      version: number;
      quizzes: unknown[];
    };
    envelope.quizzes.push({ id: 'corrupted_entry', title: '' });
    validStorage.setItem(QUIZ_STORAGE_KEY, JSON.stringify(envelope));

    const partialDiag = seedRepo.inspectQuizzes();
    expect(partialDiag.quizzes).toHaveLength(1);
    expect(partialDiag.quizzes[0].id).toBe(validQuiz.id);
    expect(partialDiag.recoveredFromCorruption).toBe(true);
    expect(partialDiag.droppedCorruptedEntries).toBe(1);
  });
});
