import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { EdgeRequestError } from '../_shared/errors.ts';
import {
  optionalAssignmentSettings,
  optionalIsoTimestamp,
  optionalMaxAttempts,
  optionalNullableString,
  requireUuid,
} from '../_shared/validation.ts';

export const createQuizAssignmentConfig: RpcHandlerConfig = {
  rpcName: 'create_quiz_assignment',
  buildRpcArgs(body, verifiedUserId) {
    const quizId = requireUuid(body.quizId, 'quizId');
    const title = optionalNullableString(body.title, 'title', {
      minTrimmed: 3,
      maxLength: 120,
    });
    const availableFrom = optionalIsoTimestamp(body.availableFrom, 'availableFrom');
    const dueAt = optionalIsoTimestamp(body.dueAt, 'dueAt');
    const maxAttempts = optionalMaxAttempts(body.maxAttempts);
    const settings = optionalAssignmentSettings(body.settings);

    if (availableFrom && dueAt && Date.parse(dueAt) <= Date.parse(availableFrom)) {
      throw new EdgeRequestError(
        400,
        'invalid_due_date',
        'Field "dueAt" must be strictly after "availableFrom".',
      );
    }

    return {
      p_actor_auth_id: verifiedUserId,
      p_quiz_id: quizId,
      p_title: title,
      p_available_from: availableFrom,
      p_due_at: dueAt,
      p_max_attempts: maxAttempts,
      p_settings: settings,
    };
  },
};

export function createQuizAssignmentHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(createQuizAssignmentConfig, deps);
}
