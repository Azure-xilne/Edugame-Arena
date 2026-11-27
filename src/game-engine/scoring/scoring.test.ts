import { describe, expect, it } from 'vitest';
import { calculateQuestionScore } from './index';

describe('calculateQuestionScore', () => {
  it('awards 0 points and resets streak for incorrect answers', () => {
    const result = calculateQuestionScore({
      isCorrect: false,
      basePoints: 1000,
      timeLimitMs: 20_000,
      responseTimeMs: 2_000,
      currentStreak: 4,
      enableSpeedBonus: true,
      enableStreakBonus: true,
    });

    expect(result).toEqual({
      basePoints: 0,
      speedBonus: 0,
      streakBonus: 0,
      totalPointsAwarded: 0,
      nextStreak: 0,
    });
  });

  it('calculates base, speed, and streak bonuses deterministically', () => {
    const result = calculateQuestionScore({
      isCorrect: true,
      basePoints: 1000,
      timeLimitMs: 20_000,
      responseTimeMs: 4_000,
      currentStreak: 2,
      enableSpeedBonus: true,
      enableStreakBonus: true,
    });

    // remainingRatio = 16000/20000 = 0.8 => speedBonus = 1000 * 0.5 * 0.8 = 400
    // nextStreak = 3 => multiplier = 2 * 0.1 = 0.2 => streakBonus = 200
    expect(result).toEqual({
      basePoints: 1000,
      speedBonus: 400,
      streakBonus: 200,
      totalPointsAwarded: 1600,
      nextStreak: 3,
    });
  });
});
