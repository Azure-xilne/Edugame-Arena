import { describe, expect, it } from 'vitest';
import { checkSupabaseConnection } from './diagnostics';

const VALID_TEST_ENV = {
  VITE_SUPABASE_URL: 'https://diag-test.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_diag_test_key_12345',
};

describe('checkSupabaseConnection', () => {
  it('returns configuration_error without calling fetch when env is missing', async () => {
    let fetchCalled = false;
    const result = await checkSupabaseConnection({
      env: {},
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      },
    });

    expect(fetchCalled).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.category).toBe('configuration_error');
    expect(result.databaseSchemaAssumed).toBe(false);
  });

  it('distinguishes network errors from configuration errors without exposing credentials', async () => {
    const result = await checkSupabaseConnection({
      env: VALID_TEST_ENV,
      fetchImpl: async () => {
        throw new Error('Failed to fetch');
      },
    });

    expect(result.ok).toBe(false);
    expect(result.category).toBe('network_error');
    expect(result.message).not.toContain('diag-test.supabase.co');
    expect(result.message).not.toContain('sb_publishable_diag_test_key');
  });

  it('reports api_error when Supabase rejects the public key', async () => {
    const result = await checkSupabaseConnection({
      env: VALID_TEST_ENV,
      fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
    });

    expect(result.ok).toBe(false);
    expect(result.category).toBe('api_error');
    expect(result.httpStatus).toBe(401);
  });

  it('reports connected and reads anonymous_users flag without assuming DB tables exist', async () => {
    const result = await checkSupabaseConnection({
      env: VALID_TEST_ENV,
      fetchImpl: async () =>
        new Response(JSON.stringify({ external: { anonymous_users: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });

    expect(result.ok).toBe(true);
    expect(result.category).toBe('connected');
    expect(result.httpStatus).toBe(200);
    expect(result.anonymousAuthEnabled).toBe(true);
    expect(result.databaseSchemaAssumed).toBe(false);
  });
});
