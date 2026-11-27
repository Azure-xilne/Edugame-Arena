import { describe, expect, it } from 'vitest';
import { formatRoomCodeDisplay, isValidRoomCodeFormat, normalizeRoomCode } from './roomCode';

describe('roomCode utilities', () => {
  it('normalizes mixed-case and hyphenated room codes', () => {
    expect(normalizeRoomCode('edu-42a!')).toBe('EDU42A');
    expect(normalizeRoomCode('abcdefgh')).toBe('ABCDEF');
  });

  it('validates 6-character alphanumeric codes', () => {
    expect(isValidRoomCodeFormat('EDU42A')).toBe(true);
    expect(isValidRoomCodeFormat('EDU42')).toBe(false);
    expect(formatRoomCodeDisplay('EDU42A')).toBe('EDU-42A');
  });
});
