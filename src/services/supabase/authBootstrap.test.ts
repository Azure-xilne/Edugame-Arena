import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GUEST_TEACHER_STORAGE_KEY,
  getOrCreateGuestTeacherProfile,
} from '../../features/auth/guestTeacher';
import {
  bootstrapSupabaseProfile,
  resetProfileBootstrapCache,
  signOutAndResetProfileBootstrap,
} from './authBootstrap';
import type { Database } from './types';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeMockBootstrapClient(
  overrides: {
    getSession?: () => Promise<{ data: { session: unknown }; error: { message: string } | null }>;
    getUser?: () => Promise<{
      data: { user: unknown };
      error: { message: string; code?: string } | null;
    }>;
    signInAnonymously?: () => Promise<{
      data: { user: unknown; session: unknown };
      error: { message: string; code?: string } | null;
    }>;
    signOut?: () => Promise<{ error: { message: string } | null }>;
    rpc?: (
      fn: string,
      args?: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  } = {},
): SupabaseClient<Database> {
  return {
    auth: {
      getSession: overrides.getSession ?? (async () => ({ data: { session: null }, error: null })),
      getUser:
        overrides.getUser ??
        (async () => ({
          data: { user: null },
          error: null,
        })),
      signInAnonymously:
        overrides.signInAnonymously ??
        (async () => ({ data: { user: null, session: null }, error: null })),
      signOut: overrides.signOut ?? (async () => ({ error: null })),
    },
    rpc:
      overrides.rpc ??
      (async () => ({
        data: null,
        error: null,
      })),
  } as unknown as SupabaseClient<Database>;
}

describe('Supabase Auth & Profile Bootstrap (Sprint 3C.1)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('bootstraps anonymous guest_teacher session, preserves legacy ID, and upserts profile', async () => {
    const storage = createMemoryStorage();
    const legacy = getOrCreateGuestTeacherProfile(storage);
    const rpcSpy = vi.fn(async (_fn: string, args?: Record<string, unknown>) => ({
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        isAnonymous: true,
        lastRoleHint: 'guest_teacher',
        displayName: 'Guest Teacher',
        avatarEmoji: '🎓',
        legacyGuestTeacherId: args?.p_legacy_guest_teacher_id ?? null,
        deletionPendingAt: null,
        createdAt: '2026-12-04T10:00:00.000Z',
        updatedAt: '2026-12-04T10:00:00.000Z',
      },
      error: null,
    }));

    const client = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: '11111111-1111-4111-8111-111111111111', is_anonymous: true },
          session: { access_token: 'jwt-1', user: { id: '11111111-1111-4111-8111-111111111111' } },
        },
        error: null,
      }),
      rpc: rpcSpy,
    });

    const result = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
      storageOverride: storage,
    });

    expect(result.status).toBe('ready');
    expect(result.userId).toBe('11111111-1111-4111-8111-111111111111');
    expect(result.profile?.legacyGuestTeacherId).toBe(legacy.teacherId);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledWith('upsert_my_profile', {
      p_display_name: 'Guest Teacher',
      p_avatar_emoji: '🎓',
      p_last_role_hint: 'guest_teacher',
      p_legacy_guest_teacher_id: legacy.teacherId,
    });
  });

  it('supports guest_player bootstrap without attaching legacy teacher IDs', async () => {
    const storage = createMemoryStorage({
      [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
        teacherId: 'gt_should_not_leak',
        displayName: 'Teacher',
        createdAt: '2026-12-04T10:00:00.000Z',
      }),
    });

    const rpcSpy = vi.fn(async () => ({
      data: {
        id: '22222222-2222-4222-8222-222222222222',
        isAnonymous: true,
        lastRoleHint: 'guest_player',
        displayName: 'Guest',
        avatarEmoji: '🚀',
        legacyGuestTeacherId: null,
        deletionPendingAt: null,
        createdAt: '2026-12-04T10:00:00.000Z',
        updatedAt: '2026-12-04T10:00:00.000Z',
      },
      error: null,
    }));

    const client = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: '22222222-2222-4222-8222-222222222222', is_anonymous: true },
          session: { access_token: 'jwt-2' },
        },
        error: null,
      }),
      rpc: rpcSpy,
    });

    const result = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_player',
      clientOverride: client,
      storageOverride: storage,
    });

    expect(result.status).toBe('ready');
    expect(rpcSpy).toHaveBeenCalledWith('upsert_my_profile', {
      p_display_name: 'Guest',
      p_avatar_emoji: '🚀',
      p_last_role_hint: 'guest_player',
      p_legacy_guest_teacher_id: null,
    });
  });

  it('prevents duplicate auth/profile RPC calls across concurrent renders and sequential repeats', async () => {
    let activeSessionUser: { id: string; is_anonymous: boolean } | null = null;
    const signInSpy = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      activeSessionUser = { id: '33333333-3333-4333-8333-333333333333', is_anonymous: true };
      return {
        data: { user: activeSessionUser, session: { user: activeSessionUser } },
        error: null,
      };
    });
    const rpcSpy = vi.fn(async () => ({
      data: {
        id: '33333333-3333-4333-8333-333333333333',
        isAnonymous: true,
        lastRoleHint: 'guest_teacher',
        displayName: 'Guest Teacher',
        avatarEmoji: '🎓',
        legacyGuestTeacherId: null,
        deletionPendingAt: null,
        createdAt: '2026-12-04T10:00:00.000Z',
        updatedAt: '2026-12-04T10:00:00.000Z',
      },
      error: null,
    }));

    const client = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: activeSessionUser ? { user: activeSessionUser } : null },
        error: null,
      }),
      getUser: async () => ({
        data: { user: activeSessionUser },
        error: null,
      }),
      signInAnonymously: signInSpy,
      rpc: rpcSpy,
    });

    const [first, second] = await Promise.all([
      bootstrapSupabaseProfile({ appRoleHint: 'guest_teacher', clientOverride: client }),
      bootstrapSupabaseProfile({ appRoleHint: 'guest_teacher', clientOverride: client }),
    ]);

    expect(first.status).toBe('ready');
    expect(second.status).toBe('ready');
    expect(signInSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledTimes(1);

    const third = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });
    expect(third.status).toBe('ready');
    expect(third.alreadyBootstrapped).toBe(true);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
  });

  it('surfaces disabled_in_dashboard without attempting workarounds', async () => {
    const rpcSpy = vi.fn();
    const client = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: { user: null, session: null },
        error: {
          message: 'Anonymous sign-ins are disabled',
          code: 'anonymous_provider_disabled',
        },
      }),
      rpc: rpcSpy,
    });

    const result = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });

    expect(result.status).toBe('disabled_in_dashboard');
    expect(result.requiredDashboardAction).toContain('Allow anonymous sign-ins');
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('detects expired sessions and refuses to silently switch user identities', async () => {
    let currentUser: { id: string; is_anonymous: boolean } | null = {
      id: '44444444-4444-4444-8444-444444444444',
      is_anonymous: true,
    };

    const client = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: currentUser ? { user: currentUser } : null },
        error: null,
      }),
      getUser: async () => ({
        data: { user: currentUser },
        error: null,
      }),
      rpc: async () => ({
        data: {
          id: '44444444-4444-4444-8444-444444444444',
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
        error: null,
      }),
    });

    const initial = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });
    expect(initial.status).toBe('ready');

    // Sudden replacement by a different identity must fail explicitly rather than switching silently.
    currentUser = {
      id: '55555555-5555-4555-8555-555555555555',
      is_anonymous: true,
    };
    const mismatch = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });
    expect(mismatch.status).toBe('identity_mismatch');

    // Explicit sign-out resets bootstrap tracking cleanly; missing session after active use reports session_expired.
    currentUser = null;
    const expired = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });
    expect(expired.status).toBe('session_expired');

    await signOutAndResetProfileBootstrap(client);
  });

  it('rejects cloud readiness when profile bootstrap RPC fails', async () => {
    const client = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: '66666666-6666-4666-8666-666666666666', is_anonymous: true },
          session: { access_token: 'jwt-6' },
        },
        error: null,
      }),
      rpc: async () => ({
        data: null,
        error: {
          message: 'Account deletion is pending (account_deletion_pending).',
          code: '42501',
        },
      }),
    });

    const result = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
    });

    expect(result.status).toBe('profile_bootstrap_failed');
    expect(result.errorCode).toBe('42501');
  });
});
