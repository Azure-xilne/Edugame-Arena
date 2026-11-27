import { describe, expect, it } from 'vitest';
import {
  addMultipleChoiceOption,
  createBlankQuestion,
  duplicateQuestionItem,
  removeMultipleChoiceOption,
  reorderQuestionList,
  setSingleCorrectOption,
} from './questionHelpers';

describe('questionHelpers', () => {
  it('creates valid blank multiple-choice and true/false questions', () => {
    const mc = createBlankQuestion('quiz_1', 0, 'multiple_choice');
    expect(mc.options).toHaveLength(4);
    expect(mc.options.filter((o) => o.isCorrect)).toHaveLength(1);

    const tf = createBlankQuestion('quiz_1', 1, 'true_false');
    expect(tf.options).toHaveLength(2);
    expect(tf.options.map((o) => o.label)).toEqual(['True', 'False']);
  });

  it('maintains exactly one correct option and respects option bounds', () => {
    let q = createBlankQuestion('quiz_1', 0, 'multiple_choice');
    const secondOptId = q.options[1].id;
    q = setSingleCorrectOption(q, secondOptId);
    expect(q.correctAnswer).toBe(secondOptId);
    expect(q.options.filter((o) => o.isCorrect).map((o) => o.id)).toEqual([secondOptId]);

    q = addMultipleChoiceOption(q);
    q = addMultipleChoiceOption(q);
    q = addMultipleChoiceOption(q); // capped at 6
    expect(q.options).toHaveLength(6);

    // Removing the currently correct option reassigns to first remaining option
    q = removeMultipleChoiceOption(q, secondOptId);
    expect(q.options).toHaveLength(5);
    expect(q.options.some((o) => o.id === q.correctAnswer && o.isCorrect)).toBe(true);

    // Cannot remove below 2 options
    for (let i = 0; i < 5; i += 1) {
      q = removeMultipleChoiceOption(q, q.options[q.options.length - 1].id);
    }
    expect(q.options).toHaveLength(2);
  });

  it('duplicates and reorders questions with updated orderIndex', () => {
    const q1 = createBlankQuestion('quiz_1', 0, 'multiple_choice');
    const q2 = duplicateQuestionItem(q1, 1);

    expect(q2.id).not.toBe(q1.id);
    expect(q2.options[0].id).not.toBe(q1.options[0].id);

    const reordered = reorderQuestionList([q1, q2], 0, 1);
    expect(reordered[0].id).toBe(q2.id);
    expect(reordered[0].orderIndex).toBe(0);
    expect(reordered[1].id).toBe(q1.id);
    expect(reordered[1].orderIndex).toBe(1);
  });
});
