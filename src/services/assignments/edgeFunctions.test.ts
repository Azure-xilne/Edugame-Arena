import { describe, expect, it, vi } from 'vitest';
import { createAdvanceSoloQuestionHandler } from '../../../supabase/functions/advance-solo-question/handler.ts';
import { createCompleteSoloAttemptHandler } from '../../../supabase/functions/complete-solo-attempt/handler.ts';
import { createQuizAssignmentHandler } from '../../../supabase/functions/create-quiz-assignment/handler.ts';
import { createStartAssignmentAttemptHandler } from '../../../supabase/functions/start-assignment-attempt/handler.ts';
import { createSubmitSoloAnswerHandler } from '../../../supabase/functions/submit-solo-answer/handler.ts';
import { createUpdateAssignmentStatusHandler } from '../../../supabase/functions/update-assignment-status/handler.ts';

const VALID_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SPOOFED_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const QUIZ_UUID = '11111111-1111-4111-8111-111111111111';
const ASSIGNMENT_UUID = '22222222-2222-4222-8222-222222222222';
const ATTEMPT_UUID = '33333333-3333-4333-8333-333333333333';
const QUESTION_UUID = '44444444-4444-4444-8444-444444444444';
const OPTION_UUID = '55555555-5555-4555-8555-555555555555';

function makeJsonRequest(
  body: unknown,
  options: { authHeader?: string | null; method?: string; origin?: string } = {},
): Request {
  const headers = new Headers();
  headers.set('content-type', 'application/json');
  if (options.authHeader !== null) {
    headers.set('authorization', options.authHeader ?? 'Bearer valid-jwt-token');
  }
  if (options.origin) {
    headers.set('origin', options.origin);
  }
  return new Request('https://example.supabase.co/functions/v1/test', {
    method: options.method ?? 'POST',
    headers,
    body: options.method === 'OPTIONS' ? undefined : JSON.stringify(body),
  });
}

describe('Supabase Edge Function Security & RPC Contracts (Sprint 3C.2)', () => {
  it('returns 401 when Authorization JWT is missing or invalid', async () => {
    const rpcSpy = vi.fn();
    const authSpy = vi.fn(async (header: string | null) =>
      header === 'Bearer valid-jwt-token' ? { userId: VALID_USER_ID } : null,
    );

    const handler = createQuizAssignmentHandler({
      authenticateUser: authSpy,
      callServiceRpc: rpcSpy,
    });

    const missingAuthRes = await handler(
      makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: null }),
    );
    expect(missingAuthRes.status).toBe(401);
    const missingPayload = (await missingAuthRes.json()) as { error: { code: string } };
    expect(missingPayload.error.code).toBe('unauthorized');

    const invalidAuthRes = await handler(
      makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: 'Bearer forged-jwt' }),
    );
    expect(invalidAuthRes.status).toBe(401);
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('responds to CORS preflight OPTIONS without requiring JWT', async () => {
    const handler = createQuizAssignmentHandler({
      getAllowedOrigins: () => 'https://app.edugame.test',
      authenticateUser: async () => null,
      callServiceRpc: async () => ({ data: null, error: null }),
    });

    const preflightRes = await handler(
      makeJsonRequest(null, {
        method: 'OPTIONS',
        authHeader: null,
        origin: 'https://app.edugame.test',
      }),
    );

    expect(preflightRes.status).toBe(200);
    expect(preflightRes.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://app.edugame.test',
    );
    expect(preflightRes.headers.get('Vary')).toBe('Origin');
  });

  it('rejects spoofed actor identity fields in request body and never forwards them to RPC', async () => {
    const rpcSpy = vi.fn();
    const handler = createQuizAssignmentHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: rpcSpy,
    });

    for (const spoofKey of ['actorAuthId', 'p_actor_auth_id', 'teacherAuthId', 'studentAuthId']) {
      const res = await handler(
        makeJsonRequest({
          quizId: QUIZ_UUID,
          [spoofKey]: SPOOFED_USER_ID,
        }),
      );
      expect(res.status).toBe(403);
      const json = (await res.json()) as { error: { code: string } };
      expect(json.error.code).toBe('actor_mismatch');
    }

    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('rejects malformed payloads and invalid assignment statuses before invoking service RPC', async () => {
    const rpcSpy = vi.fn();
    const createHandler = createQuizAssignmentHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: rpcSpy,
    });
    const statusHandler = createUpdateAssignmentStatusHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: rpcSpy,
    });
    const answerHandler = createSubmitSoloAnswerHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: rpcSpy,
    });

    // Malformed JSON
    const badJsonRes = await createHandler(
      new Request('https://example.supabase.co/functions/v1/create-quiz-assignment', {
        method: 'POST',
        headers: {
          authorization: 'Bearer valid-jwt',
          'content-type': 'application/json',
        },
        body: '{invalid-json',
      }),
    );
    expect(badJsonRes.status).toBe(400);

    // Invalid quiz UUID
    expect((await createHandler(makeJsonRequest({ quizId: 'quiz_local_id' }))).status).toBe(400);

    // Invalid due date ordering
    expect(
      (
        await createHandler(
          makeJsonRequest({
            quizId: QUIZ_UUID,
            availableFrom: '2026-12-10T10:00:00.000Z',
            dueAt: '2026-12-09T10:00:00.000Z',
          }),
        )
      ).status,
    ).toBe(400);

    // Invalid assignment status ("open" / "draft" instead of active|closed|archived)
    expect(
      (
        await statusHandler(
          makeJsonRequest({
            assignmentId: ASSIGNMENT_UUID,
            status: 'open',
          }),
        )
      ).status,
    ).toBe(400);

    // Invalid option answer UUID
    expect(
      (
        await answerHandler(
          makeJsonRequest({
            attemptId: ATTEMPT_UUID,
            sessionQuestionId: QUESTION_UUID,
            submittedAnswer: 'not-a-uuid',
          }),
        )
      ).status,
    ).toBe(400);

    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('invokes all six service-role RPCs with exact Migration 11 parameter names and JWT-derived p_actor_auth_id', async () => {
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const deps = {
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: async (name: string, args: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        return { data: { ok: true, rpc: name }, error: null };
      },
    };

    const res1 = await createQuizAssignmentHandler(deps)(
      makeJsonRequest({
        quizId: QUIZ_UUID,
        title: 'Week 1 Practice',
        maxAttempts: 3,
        settings: { enforceQuestionTimer: true, enableSpeedBonus: true },
      }),
    );
    expect(res1.status).toBe(200);

    const res2 = await createUpdateAssignmentStatusHandler(deps)(
      makeJsonRequest({ assignmentId: ASSIGNMENT_UUID, status: 'closed' }),
    );
    expect(res2.status).toBe(200);

    const res3 = await createStartAssignmentAttemptHandler(deps)(
      makeJsonRequest({ assignmentId: ASSIGNMENT_UUID, nickname: 'Alya 7A', avatarEmoji: '🦊' }),
    );
    expect(res3.status).toBe(200);

    const res4 = await createSubmitSoloAnswerHandler(deps)(
      makeJsonRequest({
        attemptId: ATTEMPT_UUID,
        sessionQuestionId: QUESTION_UUID,
        submittedAnswer: OPTION_UUID,
      }),
    );
    expect(res4.status).toBe(200);

    const res5 = await createAdvanceSoloQuestionHandler(deps)(
      makeJsonRequest({ attemptId: ATTEMPT_UUID, expectedIndex: 0 }),
    );
    expect(res5.status).toBe(200);

    const res6 = await createCompleteSoloAttemptHandler(deps)(
      makeJsonRequest({ attemptId: ATTEMPT_UUID }),
    );
    expect(res6.status).toBe(200);

    expect(rpcCalls).toEqual([
      {
        name: 'create_quiz_assignment',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_quiz_id: QUIZ_UUID,
          p_title: 'Week 1 Practice',
          p_available_from: null,
          p_due_at: null,
          p_max_attempts: 3,
          p_settings: { enforceQuestionTimer: true, enableSpeedBonus: true },
        },
      },
      {
        name: 'update_assignment_status',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_assignment_id: ASSIGNMENT_UUID,
          p_status: 'closed',
        },
      },
      {
        name: 'start_assignment_attempt',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_assignment_id: ASSIGNMENT_UUID,
          p_nickname: 'Alya 7A',
          p_avatar_emoji: '🦊',
        },
      },
      {
        name: 'submit_solo_answer',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_attempt_id: ATTEMPT_UUID,
          p_session_question_id: QUESTION_UUID,
          p_submitted_answer: OPTION_UUID,
        },
      },
      {
        name: 'advance_solo_question',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_attempt_id: ATTEMPT_UUID,
          p_expected_index: 0,
        },
      },
      {
        name: 'complete_solo_attempt',
        args: {
          p_actor_auth_id: VALID_USER_ID,
          p_attempt_id: ATTEMPT_UUID,
        },
      },
    ]);
  });

  it('sanitizes PostgreSQL authorization and conflict errors without leaking raw SQL internals', async () => {
    const handler = createStartAssignmentAttemptHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: async () => ({
        data: null,
        error: {
          code: '42501',
          message:
            'Teachers cannot start student attempts on their own assignment (teacher_cannot_attempt).',
        },
      }),
    });

    const res = await handler(makeJsonRequest({ assignmentId: ASSIGNMENT_UUID }));
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe('teacher_cannot_attempt');
    expect(json.error.message).toContain('Teachers cannot start student attempts');

    const conflictHandler = createUpdateAssignmentStatusHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      callServiceRpc: async () => ({
        data: null,
        error: {
          code: 'P0001',
          message: 'Archived assignment cannot be reactivated (assignment_archived).',
        },
      }),
    });

    const archivedRes = await conflictHandler(
      makeJsonRequest({ assignmentId: ASSIGNMENT_UUID, status: 'active' }),
    );
    expect(archivedRes.status).toBe(409);
    const archivedJson = (await archivedRes.json()) as { error: { code: string } };
    expect(archivedJson.error.code).toBe('assignment_archived');
  });

  it('rejects non-Bearer Authorization headers and never instantiates service-role client before auth succeeds', async () => {
    const createServiceCallerSpy = vi.fn(() => ({
      callServiceRpc: vi.fn(async () => ({ data: { ok: true }, error: null })),
    }));

    const handler = createQuizAssignmentHandler({
      authenticateUser: async (header) =>
        header === 'Bearer valid-jwt-token' ? { userId: VALID_USER_ID } : null,
      createServiceCaller: createServiceCallerSpy,
    });

    // Missing Bearer
    const missingRes = await handler(makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: null }));
    expect(missingRes.status).toBe(401);
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    // Non-Bearer scheme
    const basicRes = await handler(
      makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: 'Basic dXNlcjpwYXNz' }),
    );
    expect(basicRes.status).toBe(401);
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    // Invalid JWT
    const forgedRes = await handler(
      makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: 'Bearer forged-jwt' }),
    );
    expect(forgedRes.status).toBe(401);
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    // Spoofed actor even with valid JWT
    const spoofedRes = await handler(
      makeJsonRequest(
        { quizId: QUIZ_UUID, actor_auth_id: SPOOFED_USER_ID },
        { authHeader: 'Bearer valid-jwt-token' },
      ),
    );
    expect(spoofedRes.status).toBe(403);
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    // Valid JWT + valid payload creates service-role caller once after auth succeeds
    const validRes = await handler(
      makeJsonRequest({ quizId: QUIZ_UUID }, { authHeader: 'Bearer valid-jwt-token' }),
    );
    expect(validRes.status).toBe(200);
    expect(createServiceCallerSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects disallowed Origins on OPTIONS and POST without falling back to wildcard', async () => {
    const authSpy = vi.fn(async () => ({ userId: VALID_USER_ID }));
    const createServiceCallerSpy = vi.fn(() => ({
      callServiceRpc: vi.fn(async () => ({ data: { ok: true }, error: null })),
    }));

    const handler = createCompleteSoloAttemptHandler({
      getAllowedOrigins: () => 'https://app.edugame.test, https://staging.edugame.test',
      authenticateUser: authSpy,
      createServiceCaller: createServiceCallerSpy,
    });

    const evilPreflight = await handler(
      makeJsonRequest(null, {
        method: 'OPTIONS',
        authHeader: null,
        origin: 'https://evil.example',
      }),
    );
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://app.edugame.test',
    );
    expect(evilPreflight.headers.get('Vary')).toBe('Origin');

    const evilPost = await handler(
      makeJsonRequest({ attemptId: ATTEMPT_UUID }, { origin: 'https://evil.example' }),
    );
    expect(evilPost.status).toBe(403);
    expect(evilPost.headers.get('Access-Control-Allow-Origin')).toBe('https://app.edugame.test');
    const evilJson = (await evilPost.json()) as { error: { code: string } };
    expect(evilJson.error.code).toBe('origin_not_allowed');
    expect(authSpy).not.toHaveBeenCalled();
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    // Secondary configured origin is echoed cleanly
    const allowedPost = await handler(
      makeJsonRequest({ attemptId: ATTEMPT_UUID }, { origin: 'https://staging.edugame.test' }),
    );
    expect(allowedPost.status).toBe(200);
    expect(allowedPost.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://staging.edugame.test',
    );
  });

  it('rejects non-POST HTTP methods and sanitizes unexpected internal errors', async () => {
    const createServiceCallerSpy = vi.fn(() => ({
      callServiceRpc: vi.fn(async () => {
        throw new Error('postgresql://postgres:top-secret-password@db.internal:5432/postgres');
      }),
    }));

    const handler = createAdvanceSoloQuestionHandler({
      authenticateUser: async () => ({ userId: VALID_USER_ID }),
      createServiceCaller: createServiceCallerSpy,
    });

    const getRes = await handler(
      new Request('https://example.supabase.co/functions/v1/advance-solo-question', {
        method: 'GET',
      }),
    );
    expect(getRes.status).toBe(405);
    expect(createServiceCallerSpy).not.toHaveBeenCalled();

    const internalErrRes = await handler(
      makeJsonRequest({ attemptId: ATTEMPT_UUID, expectedIndex: 0 }),
    );
    expect(internalErrRes.status).toBe(500);
    const bodyText = await internalErrRes.text();
    expect(bodyText).not.toContain('top-secret-password');
    expect(bodyText).not.toContain('postgresql://');
    const parsed = JSON.parse(bodyText) as { error: { code: string; message: string } };
    expect(parsed.error.code).toBe('internal_error');
    expect(parsed.error.message).toBe('Unable to process request right now.');
  });
});
