import { describe, expect, it } from 'vitest';
import { quizDraftInputSchema } from './quiz';

function makeValidQuestion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'q_1',
    quizId: 'quiz_1',
    orderIndex: 0,
    type: 'multiple_choice' as const,
    prompt: 'What is 6 x 7?',
    options: [
      { id: 'opt_1', label: '42', isCorrect: true },
      { id: 'opt_2', label: '36', isCorrect: false },
    ],
    correctAnswer: 'opt_1',
    points: 1000,
    timeLimitSeconds: 20,
    ...overrides,
  };
}

describe('quizDraftInputSchema', () => {
  it('accepts a valid quiz draft with multiple-choice and true/false questions', () => {
    const result = quizDraftInputSchema.safeParse({
      title: 'Multiplication Warmup',
      description: 'Quick classroom review',
      subject: 'Mathematics',
      gradeLevel: 'elementary',
      gameMode: 'quick-quiz',
      competitionMode: 'individual',
      status: 'draft',
      questions: [
        makeValidQuestion(),
        makeValidQuestion({
          id: 'q_2',
          orderIndex: 1,
          type: 'true_false',
          prompt: '12 is an even number.',
          options: [
            { id: 'tf_1', label: 'True', isCorrect: true },
            { id: 'tf_2', label: 'False', isCorrect: false },
          ],
          correctAnswer: 'tf_1',
        }),
      ],
    });

    expect(result.success).toBe(true);
  });

  it('rejects a quiz without a title or without questions', () => {
    const result = quizDraftInputSchema.safeParse({
      title: 'Hi',
      subject: 'Math',
      gradeLevel: 'junior_high',
      gameMode: 'quick-quiz',
      questions: [],
    });

    expect(result.success).toBe(false);
  });

  it('rejects a question whose correctAnswer does not match any option', () => {
    const result = quizDraftInputSchema.safeParse({
      title: 'Science Check',
      subject: 'Science',
      gradeLevel: 'junior_high',
      gameMode: 'quick-quiz',
      questions: [makeValidQuestion({ correctAnswer: 'missing_opt' })],
    });

    expect(result.success).toBe(false);
  });

  it('rejects a true/false question with more than 2 options', () => {
    const result = quizDraftInputSchema.safeParse({
      title: 'True False Check',
      subject: 'Science',
      gradeLevel: 'senior_high',
      gameMode: 'true-false',
      questions: [
        makeValidQuestion({
          type: 'true_false',
          options: [
            { id: 'o1', label: 'True' },
            { id: 'o2', label: 'False' },
            { id: 'o3', label: 'Maybe' },
          ],
          correctAnswer: 'o1',
        }),
      ],
    });

    expect(result.success).toBe(false);
  });
});
