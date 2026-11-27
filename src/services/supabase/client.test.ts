import { describe, expect, it } from 'vitest';
import { getSupabaseClient, getSupabaseConfigStatus, isSupabaseConfigured } from './client';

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

  it('rejects invalid URLs safely', () => {
    const env = {
      VITE_SUPABASE_URL: 'not-a-valid-url',
      VITE_SUPABASE_ANON_KEY: 'anon-key-value-123',
    };
    const status = getSupabaseConfigStatus(env);
    expect(status.isConfigured).toBe(false);
    expect(status.reason).toBe('invalid_url');
    expect(getSupabaseClient(env)).toBeNull();
  });
});
