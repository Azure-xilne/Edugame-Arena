export interface ScoreCalculationInput {
  isCorrect: boolean;
  basePoints: number;
  timeLimitMs: number;
  responseTimeMs: number;
  currentStreak: number;
  enableSpeedBonus: boolean;
  enableStreakBonus: boolean;
}

export interface ScoreCalculationResult {
  basePoints: number;
  speedBonus: number;
  streakBonus: number;
  totalPointsAwarded: number;
  nextStreak: number;
}

/**
 * Deterministic scoring calculation shared by client preview and Edge Function validation.
 * In live multiplayer sessions, authoritative scoring is computed server-side (Sprint 3/4).
 */
export function calculateQuestionScore(input: ScoreCalculationInput): ScoreCalculationResult {
  if (!input.isCorrect) {
    return {
      basePoints: 0,
      speedBonus: 0,
      streakBonus: 0,
      totalPointsAwarded: 0,
      nextStreak: 0,
    };
  }

  const safeBase = Math.max(0, Math.round(input.basePoints));
  const safeLimit = Math.max(1000, input.timeLimitMs);
  const clampedResponse = Math.min(Math.max(0, input.responseTimeMs), safeLimit);

  const timeRemainingRatio = (safeLimit - clampedResponse) / safeLimit;
  const speedBonus = input.enableSpeedBonus ? Math.round(safeBase * 0.5 * timeRemainingRatio) : 0;

  const nextStreak = Math.max(0, input.currentStreak) + 1;
  const streakMultiplier = Math.min(Math.max(0, nextStreak - 1), 5) * 0.1;
  const streakBonus = input.enableStreakBonus ? Math.round(safeBase * streakMultiplier) : 0;

  return {
    basePoints: safeBase,
    speedBonus,
    streakBonus,
    totalPointsAwarded: safeBase + speedBonus + streakBonus,
    nextStreak,
  };
}
