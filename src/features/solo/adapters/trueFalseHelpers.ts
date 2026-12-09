import type { SoloQuestionOption } from '../../../services/assignments';

export interface TrueFalseOptionPair {
  trueOption: SoloQuestionOption | null;
  falseOption: SoloQuestionOption | null;
}

const TRUE_LABELS = new Set(['true', 'benar', 'yes', 'ya', 't']);
const FALSE_LABELS = new Set(['false', 'salah', 'no', 'tidak', 'f']);

/**
 * Deterministically maps question options to the True and False choice buttons while
 * preserving each option's server-issued UUID for submission.
 */
export function resolveTrueFalseOptions(
  publicOptions: readonly SoloQuestionOption[],
): TrueFalseOptionPair {
  if (publicOptions.length === 0) {
    return { trueOption: null, falseOption: null };
  }

  const normalized = publicOptions.map((opt) => ({
    opt,
    label: opt.label.trim().toLowerCase(),
  }));

  const explicitTrue = normalized.find((item) => TRUE_LABELS.has(item.label))?.opt ?? null;
  const explicitFalse = normalized.find((item) => FALSE_LABELS.has(item.label))?.opt ?? null;

  const trueOption =
    explicitTrue ??
    normalized.find((item) => item.opt.id !== explicitFalse?.id)?.opt ??
    publicOptions[0] ??
    null;

  const falseOption =
    explicitFalse && explicitFalse.id !== trueOption?.id
      ? explicitFalse
      : (normalized.find((item) => item.opt.id !== trueOption?.id)?.opt ?? null);

  return { trueOption, falseOption };
}
