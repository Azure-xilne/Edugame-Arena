import { generateStableId } from '../../services/quizzes';
import type { Question, QuestionOption, SupportedV1QuestionType } from './types';

export const V1_TIME_LIMIT_PRESETS = [10, 15, 20, 30, 45, 60, 90] as const;
export const V1_POINTS_PRESETS = [500, 1000, 1500, 2000] as const;
export const V1_SUBJECT_SUGGESTIONS = [
  'Mathematics',
  'Science',
  'English',
  'History',
  'Geography',
  'Computer Science',
  'General Knowledge',
] as const;

export function createBlankQuestion(
  quizId: string,
  orderIndex: number,
  type: SupportedV1QuestionType = 'multiple_choice',
): Question {
  if (type === 'true_false') {
    const trueOptId = generateStableId('opt');
    const falseOptId = generateStableId('opt');
    return {
      id: generateStableId('q'),
      quizId,
      orderIndex,
      type: 'true_false',
      prompt: '',
      options: [
        { id: trueOptId, label: 'True', isCorrect: true },
        { id: falseOptId, label: 'False', isCorrect: false },
      ],
      correctAnswer: trueOptId,
      explanation: '',
      points: 1000,
      timeLimitSeconds: 15,
    };
  }

  const optA = generateStableId('opt');
  const optB = generateStableId('opt');
  const optC = generateStableId('opt');
  const optD = generateStableId('opt');

  return {
    id: generateStableId('q'),
    quizId,
    orderIndex,
    type: 'multiple_choice',
    prompt: '',
    options: [
      { id: optA, label: '', isCorrect: true },
      { id: optB, label: '', isCorrect: false },
      { id: optC, label: '', isCorrect: false },
      { id: optD, label: '', isCorrect: false },
    ],
    correctAnswer: optA,
    explanation: '',
    points: 1000,
    timeLimitSeconds: 20,
  };
}

export function duplicateQuestionItem(question: Question, nextOrderIndex: number): Question {
  const idMap = new Map<string, string>();
  const clonedOptions: QuestionOption[] = question.options.map((opt) => {
    const newId = generateStableId('opt');
    idMap.set(opt.id, newId);
    return {
      ...opt,
      id: newId,
    };
  });

  const currentCorrectId = Array.isArray(question.correctAnswer)
    ? question.correctAnswer[0]
    : question.correctAnswer;
  const nextCorrectId = idMap.get(currentCorrectId) ?? clonedOptions[0]?.id ?? '';

  return {
    ...question,
    id: generateStableId('q'),
    orderIndex: nextOrderIndex,
    options: clonedOptions.map((opt) => ({
      ...opt,
      isCorrect: opt.id === nextCorrectId,
    })),
    correctAnswer: nextCorrectId,
  };
}

export function reorderQuestionList(
  questions: Question[],
  fromIndex: number,
  toIndex: number,
): Question[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= questions.length ||
    toIndex >= questions.length ||
    fromIndex === toIndex
  ) {
    return questions;
  }

  const next = [...questions];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next.map((q, index) => ({ ...q, orderIndex: index }));
}

export function setSingleCorrectOption(question: Question, optionId: string): Question {
  const exists = question.options.some((opt) => opt.id === optionId);
  if (!exists) return question;

  return {
    ...question,
    correctAnswer: optionId,
    options: question.options.map((opt) => ({
      ...opt,
      isCorrect: opt.id === optionId,
    })),
  };
}

export function addMultipleChoiceOption(question: Question): Question {
  if (question.type !== 'multiple_choice' || question.options.length >= 6) {
    return question;
  }
  return {
    ...question,
    options: [...question.options, { id: generateStableId('opt'), label: '', isCorrect: false }],
  };
}

export function removeMultipleChoiceOption(question: Question, optionId: string): Question {
  if (question.type !== 'multiple_choice' || question.options.length <= 2) {
    return question;
  }
  const filtered = question.options.filter((opt) => opt.id !== optionId);
  if (filtered.length === question.options.length) {
    return question;
  }
  const stillHasCorrect = filtered.some((opt) => opt.id === question.correctAnswer);
  const nextCorrectId = stillHasCorrect ? (question.correctAnswer as string) : filtered[0].id;

  return {
    ...question,
    correctAnswer: nextCorrectId,
    options: filtered.map((opt) => ({
      ...opt,
      isCorrect: opt.id === nextCorrectId,
    })),
  };
}
