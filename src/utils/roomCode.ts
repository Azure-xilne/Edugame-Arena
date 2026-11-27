const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Normalizes user-entered room codes by stripping whitespace and uppercasing. */
export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, ROOM_CODE_LENGTH);
}

/** Checks whether a normalized code matches the 6-character EduGame Arena format. */
export function isValidRoomCodeFormat(code: string): boolean {
  return /^[A-Z0-9]{6}$/.test(code);
}

/** Generates a local UI preview room code (authoritative codes come from Supabase in Sprint 3). */
export function formatRoomCodeDisplay(code: string): string {
  const normalized = normalizeRoomCode(code);
  if (normalized.length <= 3) return normalized;
  return `${normalized.slice(0, 3)}-${normalized.slice(3)}`;
}

export { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH };
