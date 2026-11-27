import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserRole } from '../../types';
import { getSupabaseClient, getSupabaseConfigStatus } from './client';
import type { Database } from './types';

export type AnonymousAuthStatus =
  | 'unconfigured'
  | 'unauthenticated'
  | 'authenticated'
  | 'disabled_in_dashboard'
  | 'network_error'
  | 'error';

export interface AnonymousAuthResult {
  status: AnonymousAuthStatus;
  userId?: string;
  isAnonymous?: boolean;
  /**
   * Application-level UI role orientation only.
   * NEVER trust client-supplied role claims for database or room authorization;
   * Sprint 3B+ RLS policies and Edge Functions verify auth.uid() server-side.
   */
  appRoleHint?: UserRole;
  message: string;
  requiredDashboardAction?: string;
}

const DASHBOARD_ANONYMOUS_AUTH_GUIDE =
  'In Supabase Dashboard, open Authentication -> Sign In / Providers and enable "Allow anonymous sign-ins".';

function isAnonymousDisabledMessage(message: string, code?: string): boolean {
  const normalized = message.toLowerCase();
  return (
    code === 'anonymous_provider_disabled' ||
    normalized.includes('anonymous sign-ins are disabled') ||
    normalized.includes('anonymous_provider_disabled') ||
    normalized.includes('anonymous provider is disabled')
  );
}

function isNetworkFailureMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes('failed to fetch') ||
    normalized.includes('network') ||
    normalized.includes('fetch failed') ||
    normalized.includes('enotfound')
  );
}

/**
 * Inspects the current Supabase session without triggering a sign-in or network mutation.
 */
export async function getSupabaseSessionState(
  clientOverride?: SupabaseClient<Database> | null,
): Promise<AnonymousAuthResult> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  if (!client) {
    const config = getSupabaseConfigStatus();
    return {
      status: 'unconfigured',
      message: config.message,
    };
  }

  try {
    const { data, error } = await client.auth.getSession();
    if (error) {
      return {
        status: isNetworkFailureMessage(error.message) ? 'network_error' : 'error',
        message: error.message,
      };
    }

    if (!data.session?.user) {
      return {
        status: 'unauthenticated',
        message: 'No active Supabase session.',
      };
    }

    return {
      status: 'authenticated',
      userId: data.session.user.id,
      isAnonymous: data.session.user.is_anonymous ?? false,
      message: 'Active Supabase session detected.',
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unable to read Supabase session.';
    return {
      status: isNetworkFailureMessage(msg) ? 'network_error' : 'error',
      message: msg,
    };
  }
}

/**
 * Establishes or reuses a Supabase Anonymous Auth session for a Guest Teacher or Guest Player.
 * Keeps email/password registration optional and never grants privileged authorization on the client.
 */
export async function signInAsAnonymousGuest(
  appRoleHint: UserRole,
  clientOverride?: SupabaseClient<Database> | null,
): Promise<AnonymousAuthResult> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  if (!client) {
    const config = getSupabaseConfigStatus();
    return {
      status: 'unconfigured',
      appRoleHint,
      message: config.message,
    };
  }

  const existing = await getSupabaseSessionState(client);
  if (existing.status === 'authenticated') {
    return {
      ...existing,
      appRoleHint,
    };
  }

  try {
    const { data, error } = await client.auth.signInAnonymously();

    if (error) {
      const errorCode = 'code' in error && typeof error.code === 'string' ? error.code : undefined;

      if (isAnonymousDisabledMessage(error.message, errorCode)) {
        return {
          status: 'disabled_in_dashboard',
          appRoleHint,
          message: 'Supabase Anonymous Auth is currently disabled in the project dashboard.',
          requiredDashboardAction: DASHBOARD_ANONYMOUS_AUTH_GUIDE,
        };
      }

      return {
        status: isNetworkFailureMessage(error.message) ? 'network_error' : 'error',
        appRoleHint,
        message: error.message,
      };
    }

    if (!data.user) {
      return {
        status: 'error',
        appRoleHint,
        message: 'Supabase Anonymous Auth did not return a user record.',
      };
    }

    return {
      status: 'authenticated',
      userId: data.user.id,
      isAnonymous: data.user.is_anonymous ?? true,
      appRoleHint,
      message: `Anonymous Supabase session active (${appRoleHint}).`,
    };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'Unexpected failure during anonymous sign-in.';
    return {
      status: isNetworkFailureMessage(msg) ? 'network_error' : 'error',
      appRoleHint,
      message: msg,
    };
  }
}

export async function signOutSupabaseGuest(
  clientOverride?: SupabaseClient<Database> | null,
): Promise<{ ok: boolean; message: string }> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  if (!client) {
    return { ok: true, message: 'No Supabase client configured; nothing to sign out.' };
  }

  try {
    const { error } = await client.auth.signOut();
    if (error) {
      return { ok: false, message: error.message };
    }
    return { ok: true, message: 'Signed out of Supabase session.' };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Unable to sign out.',
    };
  }
}
