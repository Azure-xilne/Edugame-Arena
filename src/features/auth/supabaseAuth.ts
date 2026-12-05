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

export {
  bootstrapSupabaseProfile,
  getSupabaseSessionState,
  signOutAndResetProfileBootstrap,
  signOutSupabaseGuest,
};
export type { AnonymousAuthResult, ProfileBootstrapResult };
