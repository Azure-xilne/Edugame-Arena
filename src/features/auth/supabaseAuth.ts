import type { SupabaseClient } from '@supabase/supabase-js';
import {
  bootstrapSupabaseProfile,
  getSupabaseSessionState,
  signInAsAnonymousGuest,
  signOutAndResetProfileBootstrap,
  signOutSupabaseGuest,
  type AnonymousAuthResult,
  type Database,
  type ProfileBootstrapResult,
} from '../../services/supabase';

/**
 * Application-level wrappers distinguishing Guest Teacher and Guest Player flows
 * while delegating actual session issuance to Supabase Anonymous Auth.
 * Server-side RLS and Edge Functions remain authoritative for room ownership.
 */
export function ensureGuestTeacherAuth(): Promise<AnonymousAuthResult> {
  return signInAsAnonymousGuest('guest_teacher');
}

export function ensureGuestPlayerAuth(): Promise<AnonymousAuthResult> {
  return signInAsAnonymousGuest('guest_player');
}

/**
 * Establishes an authenticated session AND ensures public.profiles exists via `upsert_my_profile`.
 */
export function bootstrapGuestTeacherSession(options?: {
  displayName?: string;
  avatarEmoji?: string;
  legacyGuestTeacherId?: string | null;
  clientOverride?: SupabaseClient<Database> | null;
  storageOverride?: Storage;
}): Promise<ProfileBootstrapResult> {
  return bootstrapSupabaseProfile({
    appRoleHint: 'guest_teacher',
    ...options,
  });
}

export function bootstrapGuestPlayerSession(options?: {
  displayName?: string;
  avatarEmoji?: string;
  clientOverride?: SupabaseClient<Database> | null;
}): Promise<ProfileBootstrapResult> {
  return bootstrapSupabaseProfile({
    appRoleHint: 'guest_player',
    legacyGuestTeacherId: null,
    ...options,
  });
}

export interface SwitchTeacherActionResult {
  status: 'switched' | 'sign_out_failed' | 'rebootstrap_failed';
  ok: boolean;
  tone: 'ready' | 'warning';
  title: string;
  description: string;
}

/**
 * Coordinates teacher session switch / sign-out without partially wiping active UI state
 * or refreshing the library as a new teacher when sign-out/reset fails.
 */
export async function executeSwitchTeacherSignOut(options: {
  signOutFn?: () => Promise<{ ok: boolean; message: string }>;
  onResetBeforeReload?: () => void;
  reloadLibraryFn: () => Promise<{ isCloudActive: boolean; statusMessage: string }>;
}): Promise<SwitchTeacherActionResult> {
  const performSignOut = options.signOutFn ?? (() => signOutAndResetProfileBootstrap());

  let signOutResult: { ok: boolean; message: string };
  try {
    signOutResult = await performSignOut();
  } catch (error) {
    return {
      status: 'sign_out_failed',
      ok: false,
      tone: 'warning',
      title: 'Teacher Switch Failed — Active Session Retained',
      description: `Unable to sign out of the active teacher session (${
        error instanceof Error ? error.message : 'Unexpected sign-out error.'
      }). Your current teacher session and library remain unchanged.`,
    };
  }

  if (!signOutResult.ok) {
    return {
      status: 'sign_out_failed',
      ok: false,
      tone: 'warning',
      title: 'Teacher Switch Failed — Active Session Retained',
      description: `Unable to sign out of the active teacher session (${signOutResult.message}). Your current teacher session and library remain unchanged.`,
    };
  }

  options.onResetBeforeReload?.();

  try {
    const nextLibraryState = await options.reloadLibraryFn();
    if (!nextLibraryState.isCloudActive) {
      return {
        status: 'rebootstrap_failed',
        ok: false,
        tone: 'warning',
        title: 'Previous Teacher Signed Out (New Cloud Session Failed)',
        description: `Previous teacher signed out cleanly, but initializing a new teacher cloud session failed: ${nextLibraryState.statusMessage}`,
      };
    }

    return {
      status: 'switched',
      ok: true,
      tone: 'ready',
      title: 'Teacher Session Switched Cleanly',
      description:
        'Previous teacher session and cached profile state were cleared. A fresh independent teacher profile is now active.',
    };
  } catch (error) {
    return {
      status: 'rebootstrap_failed',
      ok: false,
      tone: 'warning',
      title: 'Previous Teacher Signed Out (New Cloud Session Failed)',
      description:
        error instanceof Error
          ? error.message
          : 'Previous teacher signed out, but loading the new teacher session failed.',
    };
  }
}

export {
  bootstrapSupabaseProfile,
  getSupabaseSessionState,
  signOutAndResetProfileBootstrap,
  signOutSupabaseGuest,
};
export type { AnonymousAuthResult, ProfileBootstrapResult };
