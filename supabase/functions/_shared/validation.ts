import { EdgeRequestError } from './errors.ts';

export type AssignmentStatusValue = 'active' | 'closed' | 'archived';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NICKNAME_REGEX = /^[a-zA-Z0-9 _-]{2,20}$/;
const ASSIGNMENT_STATUS_SET = new Set<AssignmentStatusValue>(['active', 'closed', 'archived']);
const SPOOFED_ACTOR_KEYS = [
  'actorAuthId',
  'actor_auth_id',
  'p_actor_auth_id',
  'teacherAuthId',
  'teacher_auth_id',
  'studentAuthId',
  'student_auth_id',
];

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function parseJsonObjectBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new EdgeRequestError(400, 'invalid_json', 'Request body must be valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    throw new EdgeRequestError(400, 'invalid_body', 'Request body must be a JSON object.');
  }

  return parsed;
}

/**
 * Defense-in-depth: client payloads must never override `p_actor_auth_id`.
 * Reject any spoofed actor identity field immediately with HTTP 403.
 */
export function rejectSpoofedActorFields(
  body: Record<string, unknown>,
  verifiedUserId: string,
): void {
  for (const key of SPOOFED_ACTOR_KEYS) {
    if (!(key in body) || body[key] === undefined || body[key] === null) continue;
    const val = typeof body[key] === 'string' ? body[key].trim() : String(body[key]);
    if (val !== verifiedUserId) {
      throw new EdgeRequestError(
        403,
        'actor_mismatch',
        'Client-supplied actor identity does not match authenticated session.',
      );
    }
  }
}

export function requireUuid(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new EdgeRequestError(
      400,
      'invalid_uuid',
      `Field "${fieldName}" must be a valid UUID string.`,
    );
  }
  return value.trim();
}

export function optionalNullableString(
  value: unknown,
  fieldName: string,
  options?: { minTrimmed?: number; maxLength?: number },
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new EdgeRequestError(400, 'invalid_string', `Field "${fieldName}" must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (options?.minTrimmed !== undefined && trimmed.length < options.minTrimmed) {
    throw new EdgeRequestError(
      400,
      'invalid_string_length',
      `Field "${fieldName}" must be at least ${options.minTrimmed} characters.`,
    );
  }
  if (options?.maxLength !== undefined && trimmed.length > options.maxLength) {
    throw new EdgeRequestError(
      400,
      'invalid_string_length',
      `Field "${fieldName}" must be ${options.maxLength} characters or fewer.`,
    );
  }
  return trimmed;
}

export function optionalIsoTimestamp(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new EdgeRequestError(
      400,
      'invalid_timestamp',
      `Field "${fieldName}" must be a valid ISO-8601 timestamp string or null.`,
    );
  }
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) {
    throw new EdgeRequestError(
      400,
      'invalid_timestamp',
      `Field "${fieldName}" is not a valid timestamp.`,
    );
  }
  return new Date(ms).toISOString();
}

export function optionalMaxAttempts(value: unknown): number | null {
  if (value === undefined) {
    return 1;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 50) {
    throw new EdgeRequestError(
      400,
      'invalid_max_attempts',
      'Field "maxAttempts" must be null (unlimited) or an integer between 1 and 50.',
    );
  }
  return value;
}

export function optionalAssignmentSettings(value: unknown): Record<string, boolean> {
  if (value === undefined || value === null) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw new EdgeRequestError(400, 'invalid_settings', 'Field "settings" must be a JSON object.');
  }

  const allowedKeys = [
    'enforceQuestionTimer',
    'enableSpeedBonus',
    'enableStreakBonus',
    'shuffleQuestions',
    'shuffleOptions',
  ] as const;

  const cleaned: Record<string, boolean> = {};
  for (const key of allowedKeys) {
    if (key in value && value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') {
        throw new EdgeRequestError(400, 'invalid_settings', `Setting "${key}" must be a boolean.`);
      }
      cleaned[key] = value[key];
    }
  }
  return cleaned;
}

export function requireAssignmentStatus(value: unknown): AssignmentStatusValue {
  if (typeof value !== 'string' || !ASSIGNMENT_STATUS_SET.has(value as AssignmentStatusValue)) {
    throw new EdgeRequestError(
      400,
      'invalid_assignment_status',
      'Field "status" must be one of: active, closed, archived.',
    );
  }
  return value as AssignmentStatusValue;
}

export function optionalNickname(value: unknown): string {
  if (value === undefined || value === null) {
    return 'Student';
  }
  if (typeof value !== 'string') {
    throw new EdgeRequestError(400, 'invalid_nickname', 'Field "nickname" must be a string.');
  }
  const trimmed = value.trim();
  const effective = trimmed.length === 0 ? 'Student' : trimmed;
  if (!NICKNAME_REGEX.test(effective)) {
    throw new EdgeRequestError(
      400,
      'invalid_nickname',
      'Nickname must be 2-20 characters using letters, numbers, spaces, hyphens, or underscores.',
    );
  }
  return effective;
}

export function optionalAvatarEmoji(value: unknown): string {
  if (value === undefined || value === null) {
    return '🚀';
  }
  if (typeof value !== 'string') {
    throw new EdgeRequestError(400, 'invalid_avatar', 'Field "avatarEmoji" must be a string.');
  }
  const trimmed = value.trim();
  const effective = trimmed.length === 0 ? '🚀' : trimmed;
  if (effective.length > 8) {
    throw new EdgeRequestError(
      400,
      'invalid_avatar',
      'Field "avatarEmoji" must be 8 characters or fewer.',
    );
  }
  return effective;
}

export function optionalNonNegativeInt(value: unknown, fieldName: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new EdgeRequestError(
      400,
      'invalid_integer',
      `Field "${fieldName}" must be a non-negative integer or null.`,
    );
  }
  return value;
}
