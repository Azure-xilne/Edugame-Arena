export interface GuestTeacherProfile {
  teacherId: string;
  displayName: string;
  createdAt: string;
}

const GUEST_TEACHER_STORAGE_KEY = 'edugame_arena_guest_teacher_v1';

function generateGuestTeacherId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `gt_${crypto.randomUUID()}`;
  }
  return `gt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getSafeStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    return window.localStorage;
  }
  return null;
}

/**
 * Non-mutating lookup for an existing locally persisted Guest Teacher profile.
 * Returns null if no legacy local profile exists yet or if storage is invalid.
 */
export function peekGuestTeacherProfile(storage?: Storage): GuestTeacherProfile | null {
  const store = getSafeStorage(storage);
  if (!store) return null;

  try {
    const raw = store.getItem(GUEST_TEACHER_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<GuestTeacherProfile>;
    if (
      typeof parsed.teacherId === 'string' &&
      parsed.teacherId.trim().length > 0 &&
      typeof parsed.createdAt === 'string'
    ) {
      return {
        teacherId: parsed.teacherId,
        displayName:
          typeof parsed.displayName === 'string' && parsed.displayName.trim().length > 0
            ? parsed.displayName
            : 'Guest Teacher',
        createdAt: parsed.createdAt,
      };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Retrieves or creates a locally persisted Guest Teacher identifier without requiring registration.
 * Device/browser-local in Sprint 2; maps to Supabase Anonymous Auth in Sprint 3.
 */
export function getOrCreateGuestTeacherProfile(storage?: Storage): GuestTeacherProfile {
  const existing = peekGuestTeacherProfile(storage);
  if (existing) return existing;

  const store = getSafeStorage(storage);
  const fallbackProfile: GuestTeacherProfile = {
    teacherId: generateGuestTeacherId(),
    displayName: 'Guest Teacher',
    createdAt: new Date().toISOString(),
  };

  if (!store) return fallbackProfile;

  try {
    store.setItem(GUEST_TEACHER_STORAGE_KEY, JSON.stringify(fallbackProfile));
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }

  return fallbackProfile;
}

export { GUEST_TEACHER_STORAGE_KEY };
