import { describe, expect, it } from 'vitest';
import { computeQuestionTimerState } from './index';

describe('computeQuestionTimerState', () => {
  it('returns full duration when question has not started', () => {
    const state = computeQuestionTimerState(undefined, 20, 1_000_000);
    expect(state).toEqual({
      durationMs: 20_000,
      remainingMs: 20_000,
      progressRatio: 1,
      isExpired: false,
    });
  });

  it('computes elapsed and expired states deterministically', () => {
    const startedAt = '2026-11-27T10:00:00.000Z';
    const startedMs = Date.parse(startedAt);

    const mid = computeQuestionTimerState(startedAt, 20, startedMs + 5_000);
    expect(mid.remainingMs).toBe(15_000);
    expect(mid.progressRatio).toBe(0.75);
    expect(mid.isExpired).toBe(false);

    const end = computeQuestionTimerState(startedAt, 20, startedMs + 25_000);
    expect(end.remainingMs).toBe(0);
    expect(end.progressRatio).toBe(0);
    expect(end.isExpired).toBe(true);
  });
});
