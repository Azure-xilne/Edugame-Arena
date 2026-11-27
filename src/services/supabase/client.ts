import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './types';

export interface SupabaseEnvInput {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

export type SupabaseConfigFailureReason =
  'missing_env' | 'placeholder_env' | 'invalid_url' | 'invalid_key' | 'forbidden_secret_key';

export interface SupabaseConfigStatus {
  isConfigured: boolean;
  hasUrl: boolean;
  hasAnonKey: boolean;
  reason: 'ready' | SupabaseConfigFailureReason;
  message: string;
}

export interface SupabaseClientInitResult {
  client: SupabaseClient<Database> | null;
  status: SupabaseConfigStatus;
  initError?: string;
}

const PLACEHOLDER_URL_FRAGMENTS = ['your-project-ref.supabase.co', 'example.supabase.co'];
const PLACEHOLDER_KEY_FRAGMENTS = ['your-supabase-anon-key', 'placeholder'];

function isValidRootHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const isHttp = parsed.protocol === 'https:' || parsed.protocol === 'http:';
    const isRootPath = parsed.pathname === '/' || parsed.pathname === '';
    return isHttp && isRootPath && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

function containsPlaceholder(value: string, fragments: string[]): boolean {
  const normalized = value.trim().toLowerCase();
  return fragments.some((fragment) => normalized.includes(fragment));
}

function isSecretOrServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.startsWith('sb_secret_')) {
    return true;
  }

  // Inspect JWT payload role claim if key is a 3-segment JWT without logging the key.
  const parts = trimmed.split('.');
  if (parts.length === 3 && typeof atob === 'function') {
    try {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
      const payload = JSON.parse(atob(padded)) as { role?: unknown };
      if (payload.role === 'service_role') {
        return true;
      }
    } catch {
      // Non-JWT keys (such as sb_publishable_...) or malformed segments are handled below.
    }
  }

  return false;
}

function isPlausiblePublicKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.length < 10) return false;
  if (/\s/.test(trimmed)) return false;
  return true;
}

/**
 * Evaluates Supabase frontend environment configuration without throwing,
 * without exposing raw credentials, and without performing any network requests.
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
        'Supabase environment variables are missing. Running safely without backend connectivity.',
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
        'Placeholder Supabase values detected. Configure .env.local with project credentials to enable Supabase.',
    };
  }

  if (!isValidRootHttpUrl(rawUrl)) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'invalid_url',
      message:
        'VITE_SUPABASE_URL must be a valid http(s) project root URL (without paths like /rest/v1).',
    };
  }

  if (isSecretOrServiceRoleKey(rawAnonKey)) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'forbidden_secret_key',
      message:
        'Privileged secret or service_role keys are forbidden in frontend code. Use the public anon/publishable key only.',
    };
  }

  if (!isPlausiblePublicKey(rawAnonKey)) {
    return {
      isConfigured: false,
      hasUrl,
      hasAnonKey,
      reason: 'invalid_key',
      message: 'VITE_SUPABASE_ANON_KEY appears malformed.',
    };
  }

  return {
    isConfigured: true,
    hasUrl,
    hasAnonKey,
    reason: 'ready',
    message:
      'Supabase environment variables are configured for client initialization (network reachability not yet checked).',
  };
}

export function isSupabaseConfigured(env: SupabaseEnvInput = import.meta.env): boolean {
  return getSupabaseConfigStatus(env).isConfigured;
}

interface CachedSingleton {
  signature: string;
  client: SupabaseClient<Database>;
}

let cachedSingleton: CachedSingleton | null = null;

function buildEnvSignature(url: string, key: string): string {
  return `${url}::${key}`;
}

/**
 * Safely initializes or returns the singleton typed Supabase client.
 * Never throws on missing/invalid configuration and never exposes raw credentials.
 */
export function initializeSupabaseClient(
  env: SupabaseEnvInput = import.meta.env,
): SupabaseClientInitResult {
  const status = getSupabaseConfigStatus(env);
  if (!status.isConfigured) {
    return { client: null, status };
  }

  const normalizedUrl = env.VITE_SUPABASE_URL!.trim();
  const normalizedKey = env.VITE_SUPABASE_ANON_KEY!.trim();
  const signature = buildEnvSignature(normalizedUrl, normalizedKey);
  const isDefaultEnv = env === import.meta.env;

  if (isDefaultEnv && cachedSingleton && cachedSingleton.signature === signature) {
    return { client: cachedSingleton.client, status };
  }

  try {
    const client = createClient<Database>(normalizedUrl, normalizedKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });

    if (isDefaultEnv) {
      cachedSingleton = { signature, client };
    }

    return { client, status };
  } catch (error) {
    return {
      client: null,
      status,
      initError:
        error instanceof Error ? error.message : 'Failed to initialize Supabase client instance.',
    };
  }
}

/**
 * Returns a typed singleton Supabase client when VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
 * are validly configured; returns null otherwise so the app runs cleanly without credentials.
 */
export function getSupabaseClient(
  env: SupabaseEnvInput = import.meta.env,
): SupabaseClient<Database> | null {
  return initializeSupabaseClient(env).client;
}

/** Clears the cached singleton instance (intended for unit tests only). */
export function resetSupabaseClientCache(): void {
  cachedSingleton = null;
}
