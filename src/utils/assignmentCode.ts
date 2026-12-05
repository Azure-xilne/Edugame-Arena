const ASSIGNMENT_CODE_LENGTH = 8;
const ASSIGNMENT_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Normalizes user-entered 8-character assignment codes by stripping whitespace/hyphens
 * and uppercasing, matching Migration 11 `open_quiz_assignment`.
 */
export function normalizeAssignmentCode(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, ASSIGNMENT_CODE_LENGTH);
}

/** Validates normalized 8-char assignment codes against Migration 11's CHECK regex. */
export function isValidAssignmentCodeFormat(code: string): boolean {
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code);
}

/** Formats an 8-character assignment code for readability as XXXX-XXXX. */
export function formatAssignmentCodeDisplay(code: string): string {
  const normalized = normalizeAssignmentCode(code);
  if (normalized.length <= 4) return normalized;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

export { ASSIGNMENT_CODE_ALPHABET, ASSIGNMENT_CODE_LENGTH };
