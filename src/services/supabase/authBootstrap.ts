import type { SupabaseClient } from '@supabase/supabase-js';
import {
  bindGuestTeacherProfileToUser,
  isGuestTeacherProfileAvailableForUser,
  markActiveGuestTeacherSignedOut,
  markGuestTeacherProfileConflict,
  peekGuestTeacherProfile,
} from '../../features/auth/guestTeacher';
import type { UserRole } from '../../types';
import { signInAsAnonymousGuest, signOutSupabaseGuest } from './auth';
import { getSupabaseClient, getSupabaseConfigStatus } from './client';
import type { Database, ProfileRpcResponse } from './types';

export type ProfileBootstrapStatus =
  | 'ready'
  | 'unconfigured'
  | 'disabled_in_dashboard'
  | 'session_expired'
  | 'identity_mismatch'
  | 'network_error'
  | 'profile_bootstrap_failed';

export interface ProfileBootstrapOptions {
  appRoleHint?: UserRole;
  displayName?: string;
  avatarEmoji?: string;
  legacyGuestTeacherId?: string | null;
  clientOverride?: SupabaseClient<Database> | null;
  storageOverride?: Storage;
}

export interface ProfileBootstrapResult {
  status: ProfileBootstrapStatus;
  userId?: string;
  identityVerified?: boolean;
  diagnosticCachedUserId?: string;
  previousUserId?: string;
  isAnonymous?: boolean;
  appRoleHint: UserRole;
  profile?: ProfileRpcResponse;
  alreadyBootstrapped?: boolean;
  recoveredFromLegacyConflict?: boolean;
  errorCode?: string;
  message: string;
  requiredDashboardAction?: string;
}

interface SupabaseLikeError {
  message?: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
  constraint?: string | null;
}

const LEGACY_TEACHER_CONSTRAINT_NAME = 'profiles_legacy_guest_teacher_id_key';

interface ClientBootstrapState {
  epoch: number;
  lastKnownUserId?: string;
  bootstrappedProfile?: ProfileRpcResponse;
  conflictedLegacyIds: Set<string>;
  inFlight?: Promise<ProfileBootstrapResult>;
}

const LEGACY_TEACHER_ID_REGEX = /^gt_[a-zA-Z0-9_-]{4,100}$/;

let globalBootstrapEpoch = 0;
let clientStateMap = new WeakMap<SupabaseClient<Database>, ClientBootstrapState>();

function isNetworkFailureMessage(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes('failed to fetch') ||
    normalized.includes('network') ||
    normalized.includes('fetch failed') ||
    normalized.includes('enotfound') ||
    normalized.includes('timeout')
  );
}

function isSessionExpiredMessage(message: string, code?: string): boolean {
  const normalized = message.toLowerCase();
  return (
    code === 'session_not_found' ||
    code === 'bad_jwt' ||
    normalized.includes('jwt expired') ||
    normalized.includes('invalid jwt') ||
    normalized.includes('session not found') ||
    normalized.includes('refresh_token') ||
    normalized.includes('token is expired')
  );
}

function isLegacyTeacherAlreadyClaimedError(error: SupabaseLikeError): boolean {
  const code = typeof error.code === 'string' ? error.code.trim() : undefined;
  if (code !== undefined && code !== '23505') {
    return false;
  }

  const constraint = typeof error.constraint === 'string' ? error.constraint.toLowerCase() : '';
  const message = typeof error.message === 'string' ? error.message.toLowerCase() : '';
  const details = typeof error.details === 'string' ? error.details.toLowerCase() : '';

  if (constraint === LEGACY_TEACHER_CONSTRAINT_NAME) {
    return true;
  }

  return (
    message.includes('legacy_teacher_already_claimed') ||
    details.includes('legacy_teacher_already_claimed') ||
    message.includes(LEGACY_TEACHER_CONSTRAINT_NAME) ||
    details.includes(LEGACY_TEACHER_CONSTRAINT_NAME)
  );
}

function getOrCreateClientState(client: SupabaseClient<Database>): ClientBootstrapState {
  const existing = clientStateMap.get(client);
  if (existing && existing.epoch === globalBootstrapEpoch) {
    return existing;
  }

  const fresh: ClientBootstrapState = {
    epoch: globalBootstrapEpoch,
    conflictedLegacyIds: new Set<string>(),
  };
  clientStateMap.set(client, fresh);
  return fresh;
}

function isProfileRpcResponse(value: unknown): value is ProfileRpcResponse {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ProfileRpcResponse>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.isAnonymous === 'boolean' &&
    typeof candidate.displayName === 'string'
  );
}

function resolveLegacyGuestTeacherId(
  appRoleHint: UserRole,
  explicitLegacyId: string | null | undefined,
  userId: string,
  state: ClientBootstrapState,
  storageOverride?: Storage,
): string | null {
  if (explicitLegacyId !== undefined) {
    if (explicitLegacyId === null) return null;
    const trimmed = explicitLegacyId.trim();
    if (!LEGACY_TEACHER_ID_REGEX.test(trimmed)) return null;
    return state.conflictedLegacyIds.has(trimmed) ? null : trimmed;
  }

  if (appRoleHint !== 'guest_teacher') {
    return null;
  }

  const legacyProfile = peekGuestTeacherProfile(storageOverride);
  if (!legacyProfile) return null;
  const trimmed = legacyProfile.teacherId.trim();
  if (!LEGACY_TEACHER_ID_REGEX.test(trimmed)) return null;
  if (state.conflictedLegacyIds.has(trimmed)) return null;
  if (!isGuestTeacherProfileAvailableForUser(legacyProfile, userId)) {
    return null;
  }
  return trimmed;
}

async function verifyActiveSessionUser(
  client: SupabaseClient<Database>,
  appRoleHint: UserRole,
  state: ClientBootstrapState,
): Promise<
  { ok: true; userId: string; isAnonymous: boolean } | { ok: false; result: ProfileBootstrapResult }
> {
  let sessionUser: { id: string; is_anonymous?: boolean } | null;

  try {
    const { data, error } = await client.auth.getSession();
    if (error) {
      return {
        ok: false,
        result: {
          status: isNetworkFailureMessage(error.message)
            ? 'network_error'
            : isSessionExpiredMessage(error.message) || Boolean(state.lastKnownUserId)
              ? 'session_expired'
              : 'profile_bootstrap_failed',
          appRoleHint,
          previousUserId: state.lastKnownUserId,
          message: error.message,
        },
      };
    }
    sessionUser = data.session?.user ?? null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unable to inspect Supabase session.';
    return {
      ok: false,
      result: {
        status: isNetworkFailureMessage(msg) ? 'network_error' : 'profile_bootstrap_failed',
        appRoleHint,
        previousUserId: state.lastKnownUserId,
        message: msg,
      },
    };
  }

  if (sessionUser) {
    if (typeof client.auth.getUser !== 'function') {
      return {
        ok: false,
        result: {
          status: 'profile_bootstrap_failed',
          identityVerified: false,
          diagnosticCachedUserId: sessionUser.id,
          appRoleHint,
          message: 'Supabase auth.getUser() is unavailable to verify the active session.',
        },
      };
    }

    try {
      const { data: userData, error: userError } = await client.auth.getUser();
      if (userError) {
        const errorCode =
          'code' in userError && typeof userError.code === 'string' ? userError.code : undefined;
        return {
          ok: false,
          result: {
            status: isNetworkFailureMessage(userError.message)
              ? 'network_error'
              : 'session_expired',
            identityVerified: false,
            diagnosticCachedUserId: sessionUser.id,
            appRoleHint,
            errorCode,
            message: isNetworkFailureMessage(userError.message)
              ? userError.message
              : 'Your Supabase session is expired or invalid. Please refresh or sign in again.',
          },
        };
      }
      if (!userData?.user) {
        return {
          ok: false,
          result: {
            status: 'session_expired',
            identityVerified: false,
            diagnosticCachedUserId: sessionUser.id,
            appRoleHint,
            message:
              'Your Supabase session is expired or invalid. Please refresh or sign in again.',
          },
        };
      }
      sessionUser = userData.user;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to verify authenticated user.';
      return {
        ok: false,
        result: {
          status: isNetworkFailureMessage(msg) ? 'network_error' : 'session_expired',
          identityVerified: false,
          diagnosticCachedUserId: sessionUser.id,
          appRoleHint,
          message: msg,
        },
      };
    }

    if (state.lastKnownUserId && sessionUser.id !== state.lastKnownUserId) {
      return {
        ok: false,
        result: {
          status: 'identity_mismatch',
          identityVerified: true,
          userId: sessionUser.id,
          previousUserId: state.lastKnownUserId,
          appRoleHint,
          message:
            'Active Supabase identity changed unexpectedly. Refusing to silently switch user identities.',
        },
      };
    }

    return {
      ok: true,
      userId: sessionUser.id,
      isAnonymous: sessionUser.is_anonymous ?? false,
    };
  }

  // No session found: never silently mint a new user if an identity was already established.
  if (state.lastKnownUserId) {
    return {
      ok: false,
      result: {
        status: 'session_expired',
        previousUserId: state.lastKnownUserId,
        appRoleHint,
        message:
          'Your previous Supabase session ended or expired. Re-authenticate explicitly before cloud operations.',
      },
    };
  }

  const signInResult = await signInAsAnonymousGuest(appRoleHint, client);
  if (signInResult.status === 'disabled_in_dashboard') {
    return {
      ok: false,
      result: {
        status: 'disabled_in_dashboard',
        appRoleHint,
        message: signInResult.message,
        requiredDashboardAction: signInResult.requiredDashboardAction,
      },
    };
  }

  if (signInResult.status === 'network_error') {
    return {
      ok: false,
      result: {
        status: 'network_error',
        appRoleHint,
        message: signInResult.message,
      },
    };
  }

  if (signInResult.status !== 'authenticated' || !signInResult.userId) {
    return {
      ok: false,
      result: {
        status: 'profile_bootstrap_failed',
        appRoleHint,
        message: signInResult.message,
      },
    };
  }

  return {
    ok: true,
    userId: signInResult.userId,
    isAnonymous: signInResult.isAnonymous ?? true,
  };
}

async function executeBootstrap(
  client: SupabaseClient<Database>,
  state: ClientBootstrapState,
  options: ProfileBootstrapOptions,
): Promise<ProfileBootstrapResult> {
  const appRoleHint: UserRole = options.appRoleHint ?? 'guest_teacher';
  const sessionCheck = await verifyActiveSessionUser(client, appRoleHint, state);
  if (!sessionCheck.ok) {
    return sessionCheck.result;
  }

  const { userId, isAnonymous } = sessionCheck;

  if (state.bootstrappedProfile && state.bootstrappedProfile.id === userId) {
    state.lastKnownUserId = userId;
    return {
      status: 'ready',
      userId,
      identityVerified: true,
      isAnonymous,
      appRoleHint,
      profile: state.bootstrappedProfile,
      alreadyBootstrapped: true,
      message: 'Supabase profile already bootstrapped for this session.',
    };
  }

  const legacyId = resolveLegacyGuestTeacherId(
    appRoleHint,
    options.legacyGuestTeacherId,
    userId,
    state,
    options.storageOverride,
  );

  const invokeUpsertProfile = (candidateLegacyId: string | null) =>
    client.rpc('upsert_my_profile', {
      p_display_name:
        options.displayName ?? (appRoleHint === 'guest_teacher' ? 'Guest Teacher' : 'Guest'),
      p_avatar_emoji: options.avatarEmoji ?? (appRoleHint === 'guest_teacher' ? '🎓' : '🚀'),
      p_last_role_hint: appRoleHint,
      p_legacy_guest_teacher_id: candidateLegacyId,
    });

  try {
    let { data, error } = await invokeUpsertProfile(legacyId);
    let recoveredFromLegacyConflict = false;

    if (error && legacyId !== null && isLegacyTeacherAlreadyClaimedError(error)) {
      state.conflictedLegacyIds.add(legacyId);
      markGuestTeacherProfileConflict(legacyId, userId, options.storageOverride);

      const retryResponse = await invokeUpsertProfile(null);
      data = retryResponse.data;
      error = retryResponse.error;
      recoveredFromLegacyConflict = !error;
    }

    if (error) {
      const errorCode = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
      return {
        status: isNetworkFailureMessage(error.message)
          ? 'network_error'
          : 'profile_bootstrap_failed',
        userId,
        identityVerified: true,
        isAnonymous,
        appRoleHint,
        errorCode,
        message: error.message,
      };
    }

    if (!isProfileRpcResponse(data) || data.id !== userId) {
      return {
        status: 'profile_bootstrap_failed',
        userId,
        identityVerified: true,
        isAnonymous,
        appRoleHint,
        message:
          'Profile bootstrap returned invalid or mismatched user data; cloud operations remain blocked.',
      };
    }

    const claimedLegacyId =
      data.legacyGuestTeacherId ?? (recoveredFromLegacyConflict ? null : legacyId);
    if (claimedLegacyId) {
      bindGuestTeacherProfileToUser(claimedLegacyId, userId, options.storageOverride);
    }

    state.lastKnownUserId = userId;
    state.bootstrappedProfile = data;

    return {
      status: 'ready',
      userId,
      identityVerified: true,
      isAnonymous: data.isAnonymous,
      appRoleHint,
      profile: data,
      alreadyBootstrapped: false,
      ...(recoveredFromLegacyConflict ? { recoveredFromLegacyConflict: true } : {}),
      message: recoveredFromLegacyConflict
        ? 'Supabase session recovered cleanly with an independent teacher cloud profile.'
        : 'Supabase session and profile bootstrapped cleanly.',
    };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'Unexpected failure during profile bootstrap.';
    return {
      status: isNetworkFailureMessage(msg) ? 'network_error' : 'profile_bootstrap_failed',
      userId,
      identityVerified: true,
      isAnonymous,
      appRoleHint,
      message: msg,
    };
  }
}

/**
 * Reliable auth & profile bootstrap sequence required before any cloud quiz operation:
 * 1) verify or create Supabase session without switching identities,
 * 2) read authoritative auth user ID,
 * 3) upsert public.profiles via `upsert_my_profile`,
 * 4) deduplicate concurrent/repeated React renders.
 */
export async function bootstrapSupabaseProfile(
  options: ProfileBootstrapOptions = {},
): Promise<ProfileBootstrapResult> {
  const appRoleHint: UserRole = options.appRoleHint ?? 'guest_teacher';
  const client =
    options.clientOverride !== undefined ? options.clientOverride : getSupabaseClient();

  if (!client) {
    const config = getSupabaseConfigStatus();
    return {
      status: 'unconfigured',
      appRoleHint,
      message: config.message,
    };
  }

  const state = getOrCreateClientState(client);
  if (state.inFlight) {
    return state.inFlight;
  }

  const promise = executeBootstrap(client, state, options).finally(() => {
    if (state.inFlight === promise) {
      state.inFlight = undefined;
    }
  });

  state.inFlight = promise;
  return promise;
}

/**
 * Signs out cleanly and clears cached profile bootstrap identity ONLY after sign-out succeeds.
 * On failure, active bootstrap state and guest teacher binding are preserved fail-closed.
 */
export async function signOutAndResetProfileBootstrap(
  clientOverride?: SupabaseClient<Database> | null,
  storageOverride?: Storage,
): Promise<{ ok: boolean; message: string }> {
  const client = clientOverride !== undefined ? clientOverride : getSupabaseClient();
  const state = client ? clientStateMap.get(client) : undefined;
  const departingUserId = state?.lastKnownUserId ?? state?.bootstrappedProfile?.id ?? null;

  let signOutResult: { ok: boolean; message: string };
  try {
    signOutResult = await signOutSupabaseGuest(client);
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : 'Unable to sign out cleanly; active teacher session remains unchanged.',
    };
  }

  if (!signOutResult.ok) {
    return signOutResult;
  }

  try {
    markActiveGuestTeacherSignedOut(departingUserId, storageOverride);
    if (client) {
      clientStateMap.delete(client);
    }
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? `Signed out of Auth, but local profile reset failed: ${error.message}`
          : 'Signed out of Auth, but local profile reset failed.',
    };
  }

  return signOutResult;
}

/** Clears cached bootstrap state across clients (intended for tests or explicit session resets). */
export function resetProfileBootstrapCache(): void {
  globalBootstrapEpoch += 1;
  clientStateMap = new WeakMap<SupabaseClient<Database>, ClientBootstrapState>();
}
