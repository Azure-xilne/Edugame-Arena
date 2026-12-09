export interface GuestTeacherProfile {
  teacherId: string;
  displayName: string;
  createdAt: string;
  boundAuthUserId?: string;
  conflictedAuthUserIds?: string[];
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

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

function writeGuestTeacherProfile(profile: GuestTeacherProfile, storage?: Storage): void {
  const store = getSafeStorage(storage);
  if (!store) return;

  try {
    store.setItem(GUEST_TEACHER_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }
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
      const boundAuthUserId =
        typeof parsed.boundAuthUserId === 'string' && parsed.boundAuthUserId.trim().length > 0
          ? parsed.boundAuthUserId.trim()
          : undefined;
      const conflictedAuthUserIds = normalizeStringArray(parsed.conflictedAuthUserIds);

      return {
        teacherId: parsed.teacherId,
        displayName:
          typeof parsed.displayName === 'string' && parsed.displayName.trim().length > 0
            ? parsed.displayName
            : 'Guest Teacher',
        createdAt: parsed.createdAt,
        ...(boundAuthUserId ? { boundAuthUserId } : {}),
        ...(conflictedAuthUserIds ? { conflictedAuthUserIds } : {}),
      };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Returns whether the locally persisted legacy teacher ID is safe to propose for `authUserId`.
 * Rejects IDs already bound to another auth user or previously rejected for this auth user.
 */
export function isGuestTeacherProfileAvailableForUser(
  profile: GuestTeacherProfile,
  authUserId: string,
): boolean {
  if (profile.boundAuthUserId && profile.boundAuthUserId !== authUserId) {
    return false;
  }
  if (profile.conflictedAuthUserIds?.includes(authUserId)) {
    return false;
  }
  return true;
}

/**
 * Records non-destructively that `teacherId` belongs to `authUserId`.
 * Never alters quiz storage or profiles bound to another auth user.
 */
export function bindGuestTeacherProfileToUser(
  teacherId: string,
  authUserId: string,
  storage?: Storage,
): GuestTeacherProfile | null {
  const existing = peekGuestTeacherProfile(storage);
  if (!existing || existing.teacherId !== teacherId) return existing;
  if (existing.boundAuthUserId && existing.boundAuthUserId !== authUserId) {
    return existing;
  }
  if (existing.boundAuthUserId === authUserId) {
    return existing;
  }

  const updated: GuestTeacherProfile = {
    ...existing,
    boundAuthUserId: authUserId,
  };
  writeGuestTeacherProfile(updated, storage);
  return updated;
}

/**
 * Marks a legacy teacher ID as conflicted for `authUserId` without erasing local quiz drafts
 * or mutating another teacher's ownership record.
 */
export function markGuestTeacherProfileConflict(
  teacherId: string,
  authUserId: string,
  storage?: Storage,
): GuestTeacherProfile | null {
  const existing = peekGuestTeacherProfile(storage);
  if (!existing || existing.teacherId !== teacherId) return existing;

  const nextConflicts = Array.from(
    new Set([...(existing.conflictedAuthUserIds ?? []), authUserId]),
  );
  const updated: GuestTeacherProfile = {
    ...existing,
    conflictedAuthUserIds: nextConflicts,
  };
  writeGuestTeacherProfile(updated, storage);
  return updated;
}

/**
 * Prevents the next teacher session on a shared browser from automatically attempting to claim
 * the departing teacher's `edugame_arena_guest_teacher_v1` legacy ID.
 */
export function markActiveGuestTeacherSignedOut(
  departingAuthUserId?: string | null,
  storage?: Storage,
): void {
  const existing = peekGuestTeacherProfile(storage);
  if (!existing) return;

  if (existing.boundAuthUserId) return;

  const marker =
    departingAuthUserId && departingAuthUserId.trim().length > 0
      ? departingAuthUserId.trim()
      : `signed_out_${Date.now().toString(36)}`;

  writeGuestTeacherProfile(
    {
      ...existing,
      boundAuthUserId: marker,
    },
    storage,
  );
}

/**
 * Retrieves or creates a locally persisted Guest Teacher identifier without requiring registration.
 * Device/browser-local in Sprint 2; maps to Supabase Anonymous Auth in Sprint 3.
 */
export function getOrCreateGuestTeacherProfile(storage?: Storage): GuestTeacherProfile {
  const existing = peekGuestTeacherProfile(storage);
  if (existing) return existing;

  const fallbackProfile: GuestTeacherProfile = {
    teacherId: generateGuestTeacherId(),
    displayName: 'Guest Teacher',
    createdAt: new Date().toISOString(),
  };

  writeGuestTeacherProfile(fallbackProfile, storage);
  return fallbackProfile;
}

export { GUEST_TEACHER_STORAGE_KEY };
