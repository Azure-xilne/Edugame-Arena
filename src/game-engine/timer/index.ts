export interface QuestionTimerState {
  durationMs: number;
  remainingMs: number;
  progressRatio: number;
  isExpired: boolean;
}

/** Computes deterministic remaining time from a UTC start timestamp and duration. */
export function computeQuestionTimerState(
  startedAtIso: string | undefined,
  durationSeconds: number,
  nowMs: number = Date.now(),
): QuestionTimerState {
  const durationMs = Math.max(1000, durationSeconds * 1000);
  if (!startedAtIso) {
    return {
      durationMs,
      remainingMs: durationMs,
      progressRatio: 1,
      isExpired: false,
    };
  }

  const startedMs = Date.parse(startedAtIso);
  if (Number.isNaN(startedMs)) {
    return {
      durationMs,
      remainingMs: durationMs,
      progressRatio: 1,
      isExpired: false,
    };
  }

  const elapsedMs = Math.max(0, nowMs - startedMs);
  const remainingMs = Math.max(0, durationMs - elapsedMs);

  return {
    durationMs,
    remainingMs,
    progressRatio: remainingMs / durationMs,
    isExpired: remainingMs <= 0,
  };
}
