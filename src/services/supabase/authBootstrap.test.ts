import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GUEST_TEACHER_STORAGE_KEY,
  getOrCreateGuestTeacherProfile,
  peekGuestTeacherProfile,
} from '../../features/auth/guestTeacher';
import { executeSwitchTeacherSignOut } from '../../features/auth/supabaseAuth';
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

  it('recovers non-destructively from 23505 legacy_teacher_already_claimed with a single null retry without hijacking original owner or deleting local quizzes', async () => {
    const teacher1Id = '11111111-1111-4111-8111-111111111111';
    const teacher2Id = '22222222-2222-4222-8222-222222222222';
    const claimedLegacyId = 'gt_claimed_by_teacher1';
    const profiles = new Map<string, { id: string; legacyGuestTeacherId: string | null }>([
      [teacher1Id, { id: teacher1Id, legacyGuestTeacherId: claimedLegacyId }],
    ]);

    const storage = createMemoryStorage({
      [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
        teacherId: claimedLegacyId,
        displayName: 'Teacher 1',
        createdAt: '2026-12-04T10:00:00.000Z',
      }),
      edugame_arena_quizzes_v1: JSON.stringify({
        version: 1,
        quizzes: [{ id: 'quiz_matematika_dasar', title: 'matematika dasar' }],
      }),
    });

    const rpcSpy = vi.fn(async (_fn: string, args?: Record<string, unknown>) => {
      const legacyArg = (args?.p_legacy_guest_teacher_id as string | null) ?? null;
      if (legacyArg) {
        const claimedOwner = Array.from(profiles.values()).find(
          (p) => p.legacyGuestTeacherId === legacyArg && p.id !== teacher2Id,
        );
        if (claimedOwner) {
          return {
            data: null,
            error: {
              message:
                'Legacy guest teacher ID is already linked to another profile (legacy_teacher_already_claimed).',
              code: '23505',
            },
          };
        }
      }

      const existing = profiles.get(teacher2Id);
      const nextLegacy = existing?.legacyGuestTeacherId ?? legacyArg;
      profiles.set(teacher2Id, { id: teacher2Id, legacyGuestTeacherId: nextLegacy });

      return {
        data: {
          id: teacher2Id,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: nextLegacy,
          deletionPendingAt: null,
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        error: null,
      };
    });

    const client = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: teacher2Id, is_anonymous: true },
          session: { access_token: 'jwt-t2', user: { id: teacher2Id } },
        },
        error: null,
      }),
      rpc: rpcSpy,
    });

    const first = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
      storageOverride: storage,
    });

    expect(first.status).toBe('ready');
    expect(first.userId).toBe(teacher2Id);
    expect(first.recoveredFromLegacyConflict).toBe(true);
    expect(first.profile?.legacyGuestTeacherId).toBeNull();
    expect(rpcSpy).toHaveBeenCalledTimes(2);
    expect(rpcSpy.mock.calls[0][1]?.p_legacy_guest_teacher_id).toBe(claimedLegacyId);
    expect(rpcSpy.mock.calls[1][1]?.p_legacy_guest_teacher_id).toBeNull();

    // Original owner's profile & local quiz drafts remain untouched.
    expect(profiles.get(teacher1Id)?.legacyGuestTeacherId).toBe(claimedLegacyId);
    expect(storage.getItem('edugame_arena_quizzes_v1')).toContain('matematika dasar');

    // Subsequent page reload with same user must skip conflicted legacy ID directly (only 1 RPC call).
    resetProfileBootstrapCache();
    rpcSpy.mockClear();
    const reload = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
      storageOverride: storage,
    });
    expect(reload.status).toBe('ready');
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy.mock.calls[0][1]?.p_legacy_guest_teacher_id).toBeNull();
  });

  it('retries at most once on 23505 and keeps 42501, P0001, and network errors strictly fail-closed', async () => {
    const teacher2Id = '22222222-2222-4222-8222-222222222222';
    const storage = createMemoryStorage({
      [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
        teacherId: 'gt_conflict_once',
        displayName: 'Teacher 1',
        createdAt: '2026-12-04T10:00:00.000Z',
      }),
    });

    // 1. If retry with null also fails, never retry more than once.
    const doubleFailSpy = vi.fn(async () => ({
      data: null,
      error: { message: 'legacy_teacher_already_claimed', code: '23505' },
    }));
    const doubleFailClient = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: { user: { id: teacher2Id, is_anonymous: true }, session: { access_token: 'jwt' } },
        error: null,
      }),
      rpc: doubleFailSpy,
    });
    const doubleFailRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: doubleFailClient,
      storageOverride: storage,
    });
    expect(doubleFailRes.status).toBe('profile_bootstrap_failed');
    expect(doubleFailSpy).toHaveBeenCalledTimes(2);

    // 2. Non-conflict errors (42501, P0001, network error) never trigger null retry.
    const nonConflictCases = [
      {
        code: '42501',
        message: 'account_deletion_pending',
        expectedStatus: 'profile_bootstrap_failed',
      },
      { code: 'P0001', message: 'Custom domain error', expectedStatus: 'profile_bootstrap_failed' },
      { code: 'FETCH_ERR', message: 'Failed to fetch', expectedStatus: 'network_error' },
    ] as const;

    for (const testCase of nonConflictCases) {
      resetProfileBootstrapCache();
      const freshStorage = createMemoryStorage({
        [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
          teacherId: 'gt_fresh_check',
          displayName: 'Teacher',
          createdAt: '2026-12-04T10:00:00.000Z',
        }),
      });
      const spy = vi.fn(async () => ({
        data: null,
        error: { code: testCase.code, message: testCase.message },
      }));
      const client = makeMockBootstrapClient({
        signInAnonymously: async () => ({
          data: { user: { id: teacher2Id, is_anonymous: true }, session: { access_token: 'jwt' } },
          error: null,
        }),
        rpc: spy,
      });
      const res = await bootstrapSupabaseProfile({
        appRoleHint: 'guest_teacher',
        clientOverride: client,
        storageOverride: freshStorage,
      });
      expect(res.status).toBe(testCase.expectedStatus);
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('binds legacy ID on sign-out so the next teacher session on the same browser does not collide', async () => {
    const teacher1Id = '11111111-1111-4111-8111-111111111111';
    const teacher2Id = '22222222-2222-4222-8222-222222222222';
    let currentUser: { id: string; is_anonymous: boolean } | null = null;
    const storage = createMemoryStorage();
    const legacy = getOrCreateGuestTeacherProfile(storage);

    const rpcSpy = vi.fn(async (_fn: string, args?: Record<string, unknown>) => ({
      data: {
        id: currentUser!.id,
        isAnonymous: true,
        lastRoleHint: 'guest_teacher',
        displayName: 'Guest Teacher',
        avatarEmoji: '🎓',
        legacyGuestTeacherId: args?.p_legacy_guest_teacher_id ?? null,
        deletionPendingAt: null,
        createdAt: '2026-12-09T00:00:00.000Z',
        updatedAt: '2026-12-09T00:00:00.000Z',
      },
      error: null,
    }));

    let nextUid = teacher1Id;
    const client = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: currentUser ? { user: currentUser } : null },
        error: null,
      }),
      getUser: async () => ({
        data: { user: currentUser },
        error: null,
      }),
      signInAnonymously: async () => {
        currentUser = { id: nextUid, is_anonymous: true };
        return { data: { user: currentUser, session: { user: currentUser } }, error: null };
      },
      signOut: async () => {
        currentUser = null;
        return { error: null };
      },
      rpc: rpcSpy,
    });

    const t1Res = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
      storageOverride: storage,
    });
    expect(t1Res.status).toBe('ready');
    expect(t1Res.profile?.legacyGuestTeacherId).toBe(legacy.teacherId);

    await signOutAndResetProfileBootstrap(client, storage);

    nextUid = teacher2Id;
    rpcSpy.mockClear();
    const t2Res = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: client,
      storageOverride: storage,
    });
    expect(t2Res.status).toBe('ready');
    expect(t2Res.userId).toBe(teacher2Id);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy.mock.calls[0][1]?.p_legacy_guest_teacher_id).toBeNull();
  });

  it('F-03: distinguishes cached getSession from server-verified getUser across valid, network_error, empty, and expired sessions', async () => {
    const cachedUid = '77777777-7777-4777-8777-777777777777';

    // 1. getSession() succeeds AND getUser() succeeds -> identityVerified: true, userId set.
    const verifiedClient = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: { user: { id: cachedUid, is_anonymous: true } } },
        error: null,
      }),
      getUser: async () => ({
        data: { user: { id: cachedUid, is_anonymous: true } },
        error: null,
      }),
      rpc: async () => ({
        data: {
          id: cachedUid,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        error: null,
      }),
    });
    const verifiedRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: verifiedClient,
    });
    expect(verifiedRes.status).toBe('ready');
    expect(verifiedRes.userId).toBe(cachedUid);
    expect(verifiedRes.identityVerified).toBe(true);

    // 2. getSession() succeeds, getUser() fails due to network error -> fail-closed: userId undefined, identityVerified false.
    resetProfileBootstrapCache();
    const netFailClient = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: { user: { id: cachedUid, is_anonymous: true } } },
        error: null,
      }),
      getUser: async () => ({
        data: { user: null },
        error: { message: 'Failed to fetch', code: 'NETWORK_ERROR' },
      }),
    });
    const netFailRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: netFailClient,
    });
    expect(netFailRes.status).toBe('network_error');
    expect(netFailRes.userId).toBeUndefined();
    expect(netFailRes.identityVerified).toBe(false);
    expect(netFailRes.diagnosticCachedUserId).toBe(cachedUid);

    // 3. No session (cold start) and anonymous sign-in fails -> fail-closed with no userId.
    resetProfileBootstrapCache();
    const noSessionClient = makeMockBootstrapClient({
      getSession: async () => ({ data: { session: null }, error: null }),
      signInAnonymously: async () => ({
        data: { user: null, session: null },
        error: { message: 'Failed to fetch' },
      }),
    });
    const noSessionRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: noSessionClient,
    });
    expect(noSessionRes.status).toBe('network_error');
    expect(noSessionRes.userId).toBeUndefined();
    expect(noSessionRes.identityVerified).toBeUndefined();

    // 4. Expired / invalid session (getUser returns null user or session_not_found) -> fail-closed, never verified.
    resetProfileBootstrapCache();
    const expiredNullUserClient = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: { user: { id: cachedUid, is_anonymous: true } } },
        error: null,
      }),
      getUser: async () => ({ data: { user: null }, error: null }),
    });
    const expiredNullRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: expiredNullUserClient,
    });
    expect(expiredNullRes.status).toBe('session_expired');
    expect(expiredNullRes.userId).toBeUndefined();
    expect(expiredNullRes.identityVerified).toBe(false);
    expect(expiredNullRes.diagnosticCachedUserId).toBe(cachedUid);
  });

  it('F-04: narrows unique constraint retry strictly to legacy_teacher_already_claimed / profiles_legacy_guest_teacher_id_key', async () => {
    const teacher2Id = '88888888-8888-4888-8888-888888888888';

    // 1. Constraint name `profiles_legacy_guest_teacher_id_key` triggers 1x retry even if message is generic.
    const constraintStorage = createMemoryStorage({
      [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
        teacherId: 'gt_by_constraint',
        displayName: 'Teacher',
        createdAt: '2026-12-09T00:00:00.000Z',
      }),
    });
    const constraintSpy = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: '23505',
          constraint: 'profiles_legacy_guest_teacher_id_key',
          message: 'duplicate key value violates unique constraint',
        },
      })
      .mockResolvedValueOnce({
        data: {
          id: teacher2Id,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: null,
          deletionPendingAt: null,
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        error: null,
      });

    const constraintClient = makeMockBootstrapClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: teacher2Id, is_anonymous: true },
          session: { user: { id: teacher2Id } },
        },
        error: null,
      }),
      rpc: constraintSpy,
    });
    const constraintRes = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: constraintClient,
      storageOverride: constraintStorage,
    });
    expect(constraintRes.status).toBe('ready');
    expect(constraintRes.recoveredFromLegacyConflict).toBe(true);
    expect(constraintSpy).toHaveBeenCalledTimes(2);

    // 2. Non-legacy 23505 (different constraint or missing constraint identification) MUST fail closed with NO retry.
    const failClosedUniqueCases = [
      {
        code: '23505',
        constraint: 'profiles_pkey',
        message: 'duplicate key value violates unique constraint "profiles_pkey"',
      },
      {
        code: '23505',
        message: 'duplicate key value violates unique constraint',
      },
      {
        code: '42501',
        message: 'legacy_teacher_already_claimed is not allowed when code is 42501',
      },
    ];

    for (const errPayload of failClosedUniqueCases) {
      resetProfileBootstrapCache();
      const s = createMemoryStorage({
        [GUEST_TEACHER_STORAGE_KEY]: JSON.stringify({
          teacherId: 'gt_fail_closed_unique',
          displayName: 'Teacher',
          createdAt: '2026-12-09T00:00:00.000Z',
        }),
      });
      const spy = vi.fn(async () => ({ data: null, error: errPayload }));
      const client = makeMockBootstrapClient({
        signInAnonymously: async () => ({
          data: {
            user: { id: teacher2Id, is_anonymous: true },
            session: { user: { id: teacher2Id } },
          },
          error: null,
        }),
        rpc: spy,
      });
      const res = await bootstrapSupabaseProfile({
        appRoleHint: 'guest_teacher',
        clientOverride: client,
        storageOverride: s,
      });
      expect(res.status).toBe('profile_bootstrap_failed');
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it('F-05: preserves active teacher session/state and skips reload when sign-out or bootstrap reset fails', async () => {
    const teacher1Id = '99999999-9999-4999-8999-999999999999';
    const storage = createMemoryStorage();
    const legacy = getOrCreateGuestTeacherProfile(storage);
    const currentUser: { id: string; is_anonymous: boolean } = {
      id: teacher1Id,
      is_anonymous: true,
    };

    const failSignOutClient = makeMockBootstrapClient({
      getSession: async () => ({
        data: { session: { user: currentUser } },
        error: null,
      }),
      getUser: async () => ({
        data: { user: currentUser },
        error: null,
      }),
      signOut: async () => ({
        error: { message: 'Network timeout during signOut' },
      }),
      rpc: async (_fn, args) => ({
        data: {
          id: teacher1Id,
          isAnonymous: true,
          lastRoleHint: 'guest_teacher',
          displayName: 'Guest Teacher',
          avatarEmoji: '🎓',
          legacyGuestTeacherId: args?.p_legacy_guest_teacher_id ?? null,
          deletionPendingAt: null,
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
        error: null,
      }),
    });

    const initial = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: failSignOutClient,
      storageOverride: storage,
    });
    expect(initial.status).toBe('ready');
    expect(peekGuestTeacherProfile(storage)?.boundAuthUserId).toBe(teacher1Id);

    // 1. When signOut fails, signOutAndResetProfileBootstrap returns ok:false and preserves active state.
    const failedSignOutRes = await signOutAndResetProfileBootstrap(failSignOutClient, storage);
    expect(failedSignOutRes.ok).toBe(false);

    // Active session & cache are preserved; subsequent bootstrap remains bound to teacher1Id.
    const postFailCheck = await bootstrapSupabaseProfile({
      appRoleHint: 'guest_teacher',
      clientOverride: failSignOutClient,
      storageOverride: storage,
    });
    expect(postFailCheck.status).toBe('ready');
    expect(postFailCheck.alreadyBootstrapped).toBe(true);
    expect(postFailCheck.userId).toBe(teacher1Id);

    // 2. Controller helper MUST NOT reset UI state or trigger reload when sign-out fails.
    const resetSpy = vi.fn();
    const reloadSpy = vi.fn(async () => ({ isCloudActive: true, statusMessage: 'ok' }));
    const switchFailedOutcome = await executeSwitchTeacherSignOut({
      signOutFn: () => signOutAndResetProfileBootstrap(failSignOutClient, storage),
      onResetBeforeReload: resetSpy,
      reloadLibraryFn: reloadSpy,
    });
    expect(switchFailedOutcome.ok).toBe(false);
    expect(switchFailedOutcome.status).toBe('sign_out_failed');
    expect(switchFailedOutcome.title).toContain('Active Session Retained');
    expect(resetSpy).not.toHaveBeenCalled();
    expect(reloadSpy).not.toHaveBeenCalled();

    // 3. When sign-out succeeds but rebootstrap of next session fails, report rebootstrap_failed explicitly.
    const rebootstrapFailReload = vi.fn(async () => ({
      isCloudActive: false,
      statusMessage: 'Profile bootstrap RPC failed',
    }));
    const rebootstrapFailOutcome = await executeSwitchTeacherSignOut({
      signOutFn: async () => ({ ok: true, message: 'Signed out' }),
      onResetBeforeReload: resetSpy,
      reloadLibraryFn: rebootstrapFailReload,
    });
    expect(rebootstrapFailOutcome.ok).toBe(false);
    expect(rebootstrapFailOutcome.status).toBe('rebootstrap_failed');
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(rebootstrapFailReload).toHaveBeenCalledTimes(1);

    // 4. Clean switch succeeds end-to-end when both sign-out and new library reload succeed.
    resetSpy.mockClear();
    const cleanReload = vi.fn(async () => ({ isCloudActive: true, statusMessage: 'Synced' }));
    const cleanOutcome = await executeSwitchTeacherSignOut({
      signOutFn: async () => ({ ok: true, message: 'Signed out' }),
      onResetBeforeReload: resetSpy,
      reloadLibraryFn: cleanReload,
    });
    expect(cleanOutcome.ok).toBe(true);
    expect(cleanOutcome.status).toBe('switched');
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(cleanReload).toHaveBeenCalledTimes(1);
    expect(legacy.teacherId).toBeTruthy();
  });
});
