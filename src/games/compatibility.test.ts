import { describe, expect, it } from 'vitest';
import { evaluateGameTemplateCompatibility } from './compatibility';

describe('evaluateGameTemplateCompatibility', () => {
  it('keeps planned games unlaunchable until gameplay is implemented', () => {
    const result = evaluateGameTemplateCompatibility(
      'quick-quiz',
      ['multiple_choice', 'true_false'],
      'individual',
    );

    expect(result).not.toBeNull();
    expect(result?.isPlayableNow).toBe(false);
    expect(result?.isLaunchable).toBe(false);
    expect(result?.isCompatibleWithV1QuestionSet).toBe(true);
  });

  it('evaluates question type alignment across templates', () => {
    const matchingGame = evaluateGameTemplateCompatibility(
      'memory-match',
      ['multiple_choice'],
      'team_battle',
    );

    expect(matchingGame?.isLaunchable).toBe(false);
    expect(matchingGame?.recommendedQuestionTypes).toContain('matching');
    expect(matchingGame?.isCompatibleWithV1QuestionSet).toBe(false);
  });
});
