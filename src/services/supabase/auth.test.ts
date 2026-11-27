import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { getSupabaseSessionState, signInAsAnonymousGuest, signOutSupabaseGuest } from './auth';
import type { Database } from './types';

function makeMockClient(overrides: {
  getSession?: () => Promise<{ data: { session: unknown }; error: { message: string } | null }>;
  signInAnonymously?: () => Promise<{
    data: { user: unknown; session: unknown };
    error: { message: string; code?: string } | null;
  }>;
  signOut?: () => Promise<{ error: { message: string } | null }>;
}): SupabaseClient<Database> {
  return {
    auth: {
      getSession: overrides.getSession ?? (async () => ({ data: { session: null }, error: null })),
      signInAnonymously:
        overrides.signInAnonymously ??
        (async () => ({ data: { user: null, session: null }, error: null })),
      signOut: overrides.signOut ?? (async () => ({ error: null })),
    },
  } as unknown as SupabaseClient<Database>;
}

describe('Supabase Anonymous Auth foundation', () => {
  it('returns unconfigured cleanly when client is null', async () => {
    const sessionState = await getSupabaseSessionState(null);
    expect(sessionState.status).toBe('unconfigured');

    const signInResult = await signInAsAnonymousGuest('guest_teacher', null);
    expect(signInResult.status).toBe('unconfigured');
    expect(signInResult.appRoleHint).toBe('guest_teacher');
  });

  it('signs in anonymously for guest_teacher and guest_player roles', async () => {
    const client = makeMockClient({
      signInAnonymously: async () => ({
        data: {
          user: { id: 'anon-user-123', is_anonymous: true },
          session: { access_token: 'mock' },
        },
        error: null,
      }),
    });

    const teacherAuth = await signInAsAnonymousGuest('guest_teacher', client);
    expect(teacherAuth.status).toBe('authenticated');
    expect(teacherAuth.userId).toBe('anon-user-123');
    expect(teacherAuth.isAnonymous).toBe(true);
    expect(teacherAuth.appRoleHint).toBe('guest_teacher');

    const playerAuth = await signInAsAnonymousGuest('guest_player', client);
    expect(playerAuth.status).toBe('authenticated');
    expect(playerAuth.appRoleHint).toBe('guest_player');
  });

  it('surfaces required dashboard action when anonymous auth is disabled', async () => {
    const client = makeMockClient({
      signInAnonymously: async () => ({
        data: { user: null, session: null },
        error: {
          message: 'Anonymous sign-ins are disabled',
          code: 'anonymous_provider_disabled',
        },
      }),
    });

    const result = await signInAsAnonymousGuest('guest_player', client);
    expect(result.status).toBe('disabled_in_dashboard');
    expect(result.requiredDashboardAction).toContain('Allow anonymous sign-ins');
  });

  it('signs out cleanly', async () => {
    const client = makeMockClient({});
    const res = await signOutSupabaseGuest(client);
    expect(res.ok).toBe(true);
  });
});
