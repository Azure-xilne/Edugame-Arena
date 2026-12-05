import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetProfileBootstrapCache } from '../supabase/authBootstrap';
import type { Database } from '../supabase/types';
import {
  AssignmentService,
  AssignmentServiceError,
  EDGE_FUNCTION_NAMES,
} from './assignmentService';

const frontendSourceModules = import.meta.glob<string>(
  ['../../**/*.ts', '../../**/*.tsx', '!../../**/*.test.ts'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const USER_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const QUIZ_UUID = '11111111-1111-4111-8111-111111111111';
const ASSIGNMENT_UUID = '22222222-2222-4222-8222-222222222222';
const ATTEMPT_UUID = '33333333-3333-4333-8333-333333333333';
const QUESTION_UUID = '44444444-4444-4444-8444-444444444444';
const OPTION_UUID = '55555555-5555-4555-8555-555555555555';

function makeMockAssignmentClient(
  overrides: {
    invoke?: (
      fnName: string,
      options?: { body?: Record<string, unknown> },
    ) => Promise<{ data: unknown; error: unknown }>;
    rpc?: (
      fnName: string,
      args?: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
    anonymousDisabled?: boolean;
  } = {},
) {
  const invokeSpy = vi.fn(
    overrides.invoke ??
      (async () => ({
        data: { data: { ok: true } },
        error: null,
      })),
  );

  const rpcSpy = vi.fn(async (fnName: string, args: Record<string, unknown> = {}) => {
    if (fnName === 'upsert_my_profile') {
      return {
        data: {
          id: USER_UUID,
          isAnonymous: true,
          lastRoleHint: args.p_last_role_hint ?? 'guest_player',
          displayName: args.p_display_name ?? 'Guest',
          avatarEmoji: args.p_avatar_emoji ?? '🚀',
          legacyGuestTeacherId: args.p_legacy_guest_teacher_id ?? null,
          deletionPendingAt: null,
          createdAt: '2026-12-04T10:00:00.000Z',
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
        error: null,
      };
    }

    if (overrides.rpc) {
      return overrides.rpc(fnName, args);
    }

    return { data: null, error: null };
  });

  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: overrides.anonymousDisabled
            ? null
            : { user: { id: USER_UUID, is_anonymous: true } },
        },
        error: null,
      }),
      getUser: async () => ({
        data: {
          user: overrides.anonymousDisabled ? null : { id: USER_UUID, is_anonymous: true },
        },
        error: null,
      }),
      signInAnonymously: async () => {
        if (overrides.anonymousDisabled) {
          return {
            data: { user: null, session: null },
            error: {
              message: 'Anonymous sign-ins are disabled',
              code: 'anonymous_provider_disabled',
            },
          };
        }
        return {
          data: {
            user: { id: USER_UUID, is_anonymous: true },
            session: { user: { id: USER_UUID, is_anonymous: true } },
          },
          error: null,
        };
      },
      signOut: async () => ({ error: null }),
    },
    functions: {
      invoke: invokeSpy,
    },
    rpc: rpcSpy,
  } as unknown as SupabaseClient<Database>;

  return { client, invokeSpy, rpcSpy };
}

describe('AssignmentService & Trust Boundary (Sprint 3C.2)', () => {
  beforeEach(() => {
    resetProfileBootstrapCache();
  });

  it('never references SUPABASE_SERVICE_ROLE_KEY or Edge runtime Deno secrets in frontend source files', () => {
    const entries = Object.entries(frontendSourceModules);
    expect(entries.length).toBeGreaterThan(10);

    for (const [, content] of entries) {
      expect(content).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
      expect(content).not.toMatch(/VITE_SUPABASE_SERVICE_ROLE/);
      expect(content).not.toMatch(/Deno\.env/);
      expect(content).not.toMatch(/sb_secret_[a-zA-Z0-9]+/);
    }
  });

  it('calls Edge Functions without sending client actor UUIDs and uses valid assignment_status values', async () => {
    const { client, invokeSpy } = makeMockAssignmentClient({
      invoke: async (fnName) => ({
        data: {
          data:
            fnName === EDGE_FUNCTION_NAMES.createQuizAssignment
              ? { assignmentId: ASSIGNMENT_UUID, status: 'active' }
              : { assignmentId: ASSIGNMENT_UUID, status: 'closed' },
        },
        error: null,
      }),
    });

    const service = new AssignmentService({ clientOverride: client });

    const created = await service.createQuizAssignment({
      quizId: QUIZ_UUID,
      title: 'Fraction Quiz Assignment',
      maxAttempts: 2,
      settings: { enforceQuestionTimer: true, enableSpeedBonus: true },
    });
    expect(created.status).toBe('active');

    await service.updateAssignmentStatus({
      assignmentId: ASSIGNMENT_UUID,
      status: 'closed',
    });

    expect(invokeSpy).toHaveBeenCalledTimes(2);
    const [firstCallName, firstCallOpts] = invokeSpy.mock.calls[0];
    expect(firstCallName).toBe('create-quiz-assignment');
    expect(firstCallOpts?.body).not.toHaveProperty('actorAuthId');
    expect(firstCallOpts?.body).not.toHaveProperty('p_actor_auth_id');
    expect(firstCallOpts?.body).not.toHaveProperty('teacherAuthId');

    // Invalid status is rejected before bootstrapping or invoking Edge Functions.
    await expect(
      service.updateAssignmentStatus({
        assignmentId: ASSIGNMENT_UUID,
        status: 'open' as unknown as 'active',
      }),
    ).rejects.toMatchObject({
      category: 'validation_error',
      code: 'invalid_assignment_status',
    });
    expect(invokeSpy).toHaveBeenCalledTimes(2);
  });

  it('does NOT silently retry non-idempotent Edge Function mutations on network failures', async () => {
    const fetchErr = new Error('Failed to send a request to the Edge Function');
    fetchErr.name = 'FunctionsFetchError';

    const { client, invokeSpy } = makeMockAssignmentClient({
      invoke: async () => ({ data: null, error: fetchErr }),
    });

    const service = new AssignmentService({ clientOverride: client });

    await expect(
      service.submitSoloAnswer({
        attemptId: ATTEMPT_UUID,
        sessionQuestionId: QUESTION_UUID,
        submittedAnswer: OPTION_UUID,
      }),
    ).rejects.toMatchObject({
      category: 'network_error',
      code: 'network_error',
    });

    expect(invokeSpy).toHaveBeenCalledTimes(1);
  });

  it('parses structured Edge Function HTTP errors cleanly without exposing internals', async () => {
    const httpError = {
      name: 'FunctionsHttpError',
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(
        JSON.stringify({
          error: {
            code: 'not_assignment_owner',
            message: 'You are not authorized to modify this assignment.',
          },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    };

    const { client } = makeMockAssignmentClient({
      invoke: async () => ({ data: null, error: httpError }),
    });

    const service = new AssignmentService({ clientOverride: client });

    await expect(
      service.updateAssignmentStatus({ assignmentId: ASSIGNMENT_UUID, status: 'archived' }),
    ).rejects.toMatchObject({
      category: 'forbidden',
      code: 'not_assignment_owner',
      httpStatus: 403,
    });
  });

  it('executes read-only Migration 11 RPCs via the authenticated client and normalizes assignment codes', async () => {
    const { client, invokeSpy, rpcSpy } = makeMockAssignmentClient({
      rpc: async (fnName) => {
        if (fnName === 'open_quiz_assignment') {
          return {
            data: {
              assignmentId: ASSIGNMENT_UUID,
              assignmentCode: 'ABCD2345',
              title: 'Unit 2 Check',
              status: 'active',
              canStartNewAttempt: true,
            },
            error: null,
          };
        }
        if (fnName === 'get_solo_attempt_state') {
          return {
            data: {
              attemptId: ATTEMPT_UUID,
              status: 'in_progress',
              phase: 'question_active',
            },
            error: null,
          };
        }
        if (fnName === 'get_assignment_results') {
          return {
            data: {
              assignmentId: ASSIGNMENT_UUID,
              totalAttempts: 1,
              completedAttempts: 1,
              attempts: [],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });

    const service = new AssignmentService({ clientOverride: client });

    const opened = await service.openQuizAssignment(' abcd-2345 ');
    expect(opened.assignmentCode).toBe('ABCD2345');

    const state = await service.getSoloAttemptState(ATTEMPT_UUID);
    expect(state.attemptId).toBe(ATTEMPT_UUID);

    const results = await service.getAssignmentResults(ASSIGNMENT_UUID);
    expect(results.totalAttempts).toBe(1);

    expect(invokeSpy).not.toHaveBeenCalled();
    expect(rpcSpy).toHaveBeenCalledWith('open_quiz_assignment', {
      p_assignment_code: 'ABCD2345',
    });
    expect(rpcSpy).toHaveBeenCalledWith('get_solo_attempt_state', {
      p_attempt_id: ATTEMPT_UUID,
    });
    expect(rpcSpy).toHaveBeenCalledWith('get_assignment_results', {
      p_assignment_id: ASSIGNMENT_UUID,
    });
  });

  it('surfaces disabled anonymous sign-ins cleanly instead of calling Edge Functions', async () => {
    const { client, invokeSpy } = makeMockAssignmentClient({ anonymousDisabled: true });
    const service = new AssignmentService({ clientOverride: client });

    try {
      await service.startAssignmentAttempt({ assignmentId: ASSIGNMENT_UUID });
      expect.unreachable('Expected disabled_in_dashboard error');
    } catch (error) {
      expect(error).toBeInstanceOf(AssignmentServiceError);
      const err = error as AssignmentServiceError;
      expect(err.category).toBe('disabled_in_dashboard');
      expect(err.requiredDashboardAction).toContain('Allow anonymous sign-ins');
    }

    expect(invokeSpy).not.toHaveBeenCalled();
  });
});
