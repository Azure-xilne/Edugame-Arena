import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './types';

export interface SupabaseEnvInput {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

export interface SupabaseConfigStatus {
  isConfigured: boolean;
  hasUrl: boolean;
  hasAnonKey: boolean;
  reason: 'ready' | 'missing_env' | 'placeholder_env' | 'invalid_url';
  message: string;
}

const PLACEHOLDER_URL_FRAGMENTS = ['your-project-ref.supabase.co', 'example.supabase.co'];
const PLACEHOLDER_KEY_FRAGMENTS = ['your-supabase-anon-key', 'placeholder'];

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function containsPlaceholder(value: string, fragments: string[]): boolean {
  const normalized = value.trim().toLowerCase();
  return fragments.some((fragment) => normalized.includes(fragment));
}

/**
 * Evaluates Supabase frontend environment configuration without throwing
 * and without performing any network requests.
 */
export function getSupabaseConfigStatus(
  env: SupabaseEnvInput = import.meta.env,
): SupabaseConfigStatus {
  const rawUrl = env.VITE_SUPABASE_URL?.trim() ?? '';
  const rawAnonKey = env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

  const hasUrl = rawUrl.length > 0;
  const hasAnonKey = rawAnonKey.length > 0;

  if (!hasUrl || !hasAnonKey) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'missing_env',
      message:
        'Supabase credentials are not set. Running in offline-safe Sprint 1 foundation mode.',
    };
  }

  if (
    containsPlaceholder(rawUrl, PLACEHOLDER_URL_FRAGMENTS) ||
    containsPlaceholder(rawAnonKey, PLACEHOLDER_KEY_FRAGMENTS)
  ) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'placeholder_env',
      message:
        'Placeholder Supabase values detected. Replace .env values in Sprint 3 to enable backend sync.',
    };
  }

  if (!isValidHttpUrl(rawUrl)) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'invalid_url',
      message: 'VITE_SUPABASE_URL must be a valid http(s) URL.',
    };
  }

  return {
    isConfigured: true,
    hasUrl,
    hasAnonKey,
    reason: 'ready',
    message: 'Supabase environment variables are present and ready for client initialization.',
  };
}

export function isSupabaseConfigured(env: SupabaseEnvInput = import.meta.env): boolean {
  return getSupabaseConfigStatus(env).isConfigured;
}

let cachedClient: SupabaseClient<Database> | null = null;

/**
 * Returns a typed Supabase client when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
 * are validly configured; returns null otherwise so Sprint 1 runs cleanly without credentials.
 * Never uses or accepts a service-role key in frontend code.
 */
export function getSupabaseClient(
  env: SupabaseEnvInput = import.meta.env,
): SupabaseClient<Database> | null {
  const status = getSupabaseConfigStatus(env);
  if (!status.isConfigured) {
    return null;
  }

  if (env === import.meta.env && cachedClient) {
    return cachedClient;
  }

  const client = createClient<Database>(
    env.VITE_SUPABASE_URL!.trim(),
    env.VITE_SUPABASE_ANON_KEY!.trim(),
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    },
  );

  if (env === import.meta.env) {
    cachedClient = client;
  }

  return client;
}
