import {
  getSupabaseConfigStatus,
  initializeSupabaseClient,
  type SupabaseConfigStatus,
  type SupabaseEnvInput,
} from './client';

export type ConnectionCheckCategory =
  'configuration_error' | 'initialization_error' | 'network_error' | 'api_error' | 'connected';

export interface SupabaseConnectionDiagnostic {
  ok: boolean;
  category: ConnectionCheckCategory;
  httpStatus?: number;
  anonymousAuthEnabled?: boolean;
  databaseSchemaAssumed: false;
  configStatus: SupabaseConfigStatus;
  message: string;
  checkedAt: string;
}

export interface ConnectionCheckOptions {
  env?: SupabaseEnvInput;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface GoTrueSettingsResponse {
  external?: {
    anonymous_users?: boolean;
  };
}

/**
 * Runs a lightweight, read-only Supabase Auth settings probe without creating tables,
 * without mutating backend state, and without exposing credentials or URLs.
 */
export async function checkSupabaseConnection(
  options: ConnectionCheckOptions = {},
): Promise<SupabaseConnectionDiagnostic> {
  const env = options.env ?? import.meta.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const checkedAt = new Date().toISOString();

  const configStatus = getSupabaseConfigStatus(env);
  if (!configStatus.isConfigured) {
    return {
      ok: false,
      category: 'configuration_error',
      databaseSchemaAssumed: false,
      configStatus,
      message: configStatus.message,
      checkedAt,
    };
  }

  const initResult = initializeSupabaseClient(env);
  if (!initResult.client) {
    return {
      ok: false,
      category: 'initialization_error',
      databaseSchemaAssumed: false,
      configStatus,
      message: initResult.initError ?? 'Unable to initialize Supabase client.',
      checkedAt,
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      category: 'network_error',
      databaseSchemaAssumed: false,
      configStatus,
      message: 'Fetch API is unavailable in this runtime environment.',
      checkedAt,
    };
  }

  const baseUrl = env.VITE_SUPABASE_URL!.trim().replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY!.trim();
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(`${baseUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      const message =
        response.status === 401 || response.status === 403
          ? `Supabase API rejected the configured public key (HTTP ${response.status}).`
          : `Supabase API responded with HTTP ${response.status}.`;

      return {
        ok: false,
        category: 'api_error',
        httpStatus: response.status,
        databaseSchemaAssumed: false,
        configStatus,
        message,
        checkedAt,
      };
    }

    let anonymousAuthEnabled: boolean | undefined;
    try {
      const payload = (await response.json()) as GoTrueSettingsResponse;
      if (typeof payload.external?.anonymous_users === 'boolean') {
        anonymousAuthEnabled = payload.external.anonymous_users;
      }
    } catch {
      // Non-JSON or omitted settings body still proves API gateway reachability.
    }

    return {
      ok: true,
      category: 'connected',
      httpStatus: response.status,
      anonymousAuthEnabled,
      databaseSchemaAssumed: false,
      configStatus,
      message:
        'Supabase Auth API is reachable and accepted the configured public key. Database tables are not queried or assumed in Sprint 3A.1.',
      checkedAt,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      category: 'network_error',
      databaseSchemaAssumed: false,
      configStatus,
      message: isAbort
        ? `Supabase API connection timed out after ${timeoutMs}ms.`
        : 'Unable to reach Supabase API due to a network or CORS error.',
      checkedAt,
    };
  } finally {
    clearTimeout(timerId);
  }
}
