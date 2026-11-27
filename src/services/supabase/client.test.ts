import { describe, expect, it } from 'vitest';
import {
  getSupabaseClient,
  getSupabaseConfigStatus,
  initializeSupabaseClient,
  isSupabaseConfigured,
  resetSupabaseClientCache,
} from './client';

function makeFakeJwt(role: string): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify({ role, iss: 'supabase' }));
  return `${header}.${payload}.fakesignature123`;
}

describe('Supabase client foundation', () => {
  it('handles missing credentials gracefully without throwing', () => {
    const status = getSupabaseConfigStatus({});
    expect(status.isConfigured).toBe(false);
    expect(status.reason).toBe('missing_env');
    expect(isSupabaseConfigured({})).toBe(false);
    expect(getSupabaseClient({})).toBeNull();
  });

  it('treats .env.example placeholder values as unconfigured', () => {
    const env = {
      VITE_SUPABASE_URL: 'https://your-project-ref.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'your-supabase-anon-key-placeholder',
    };
    const status = getSupabaseConfigStatus(env);
    expect(status.isConfigured).toBe(false);
    expect(status.reason).toBe('placeholder_env');
    expect(getSupabaseClient(env)).toBeNull();
  });

  it('rejects invalid URLs and malformed keys safely without leaking values', () => {
    const badUrlEnv = {
      VITE_SUPABASE_URL: 'not-a-valid-url',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_test_key_12345',
    };
    const urlStatus = getSupabaseConfigStatus(badUrlEnv);
    expect(urlStatus.isConfigured).toBe(false);
    expect(urlStatus.reason).toBe('invalid_url');
    expect(urlStatus.message).not.toContain('not-a-valid-url');
    expect(getSupabaseClient(badUrlEnv)).toBeNull();

    const subpathUrlEnv = {
      VITE_SUPABASE_URL: 'https://testproject.supabase.co/rest/v1',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_test_key_12345',
    };
    const subpathStatus = getSupabaseConfigStatus(subpathUrlEnv);
    expect(subpathStatus.isConfigured).toBe(false);
    expect(subpathStatus.reason).toBe('invalid_url');
    expect(getSupabaseClient(subpathUrlEnv)).toBeNull();

    const badKeyEnv = {
      VITE_SUPABASE_URL: 'https://testproject.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'short',
    };
    const keyStatus = getSupabaseConfigStatus(badKeyEnv);
    expect(keyStatus.isConfigured).toBe(false);
    expect(keyStatus.reason).toBe('invalid_key');
    expect(getSupabaseClient(badKeyEnv)).toBeNull();
  });

  it('rejects secret keys and service_role JWTs in frontend configuration', () => {
    const secretPrefixEnv = {
      VITE_SUPABASE_URL: 'https://testproject.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_secret_never_use_in_frontend',
    };
    expect(getSupabaseConfigStatus(secretPrefixEnv).reason).toBe('forbidden_secret_key');
    expect(getSupabaseClient(secretPrefixEnv)).toBeNull();

    const serviceRoleEnv = {
      VITE_SUPABASE_URL: 'https://testproject.supabase.co',
      VITE_SUPABASE_ANON_KEY: makeFakeJwt('service_role'),
    };
    expect(getSupabaseConfigStatus(serviceRoleEnv).reason).toBe('forbidden_secret_key');
    expect(getSupabaseClient(serviceRoleEnv)).toBeNull();
  });

  it('initializes a typed client for valid public configuration and supports publishable keys', () => {
    const validEnv = {
      VITE_SUPABASE_URL: 'https://testproject.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_fake_public_key_123456',
    };

    const result = initializeSupabaseClient(validEnv);
    expect(result.status.isConfigured).toBe(true);
    expect(result.status.reason).toBe('ready');
    expect(result.client).not.toBeNull();
    expect(result.initError).toBeUndefined();
    expect(result.status.message).not.toContain('testproject.supabase.co');
    expect(result.status.message).not.toContain('sb_publishable_fake');
  });

  it('reuses a single client instance for repeated default environment calls', () => {
    resetSupabaseClientCache();
    const originalUrl = import.meta.env.VITE_SUPABASE_URL;
    const originalKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

    (import.meta.env as Record<string, string | undefined>).VITE_SUPABASE_URL =
      'https://singleton-test.supabase.co';
    (import.meta.env as Record<string, string | undefined>).VITE_SUPABASE_ANON_KEY =
      makeFakeJwt('anon');

    try {
      const first = getSupabaseClient();
      const second = getSupabaseClient();
      expect(first).not.toBeNull();
      expect(second).toBe(first);
    } finally {
      (import.meta.env as Record<string, string | undefined>).VITE_SUPABASE_URL = originalUrl;
      (import.meta.env as Record<string, string | undefined>).VITE_SUPABASE_ANON_KEY = originalKey;
      resetSupabaseClientCache();
    }
  });
});
