import { describe, expect, it } from 'vitest';
import { GAME_REGISTRY, getGameById, getGamesByStatus } from './registry';

const EXPECTED_GAME_IDS = [
  'quick-quiz',
  'true-false',
  'word-scramble',
  'fill-the-gap',
  'picture-quiz',
  'number-sequence',
  'memory-match',
  'match-it',
  'logic-challenge',
  'word-search',
  'fastest-finger',
  'math-rush',
  'survival-quiz',
  'quiz-racing',
  'boss-battle',
  'put-in-order',
  'map-challenge',
  'draw-and-guess',
  'word-association',
  'mystery-challenge',
] as const;

describe('GAME_REGISTRY', () => {
  it('registers all 20 planned mini-games in exact order', () => {
    expect(GAME_REGISTRY).toHaveLength(20);
    expect(GAME_REGISTRY.map((g) => g.id)).toEqual(EXPECTED_GAME_IDS);
    expect(GAME_REGISTRY.map((g) => g.order)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
  });

  it('does not falsely mark any game as playable in Sprint 1', () => {
    expect(getGamesByStatus('playable')).toHaveLength(0);
    expect(getGamesByStatus('planned')).toHaveLength(20);
  });

  it('finds Quick Quiz as game #01', () => {
    const quickQuiz = getGameById('quick-quiz');
    expect(quickQuiz?.name).toBe('Quick Quiz');
    expect(quickQuiz?.order).toBe(1);
  });
});
