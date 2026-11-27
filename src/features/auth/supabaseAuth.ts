import {
  getSupabaseSessionState,
  signInAsAnonymousGuest,
  signOutSupabaseGuest,
  type AnonymousAuthResult,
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

export { getSupabaseSessionState, signOutSupabaseGuest };
export type { AnonymousAuthResult };
