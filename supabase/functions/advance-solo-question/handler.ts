import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { optionalNonNegativeInt, requireUuid } from '../_shared/validation.ts';

export const advanceSoloQuestionConfig: RpcHandlerConfig = {
  rpcName: 'advance_solo_question',
  buildRpcArgs(body, verifiedUserId) {
    const attemptId = requireUuid(body.attemptId, 'attemptId');
    const expectedIndex = optionalNonNegativeInt(body.expectedIndex, 'expectedIndex');

    return {
      p_actor_auth_id: verifiedUserId,
      p_attempt_id: attemptId,
      p_expected_index: expectedIndex,
    };
  },
};

export function createAdvanceSoloQuestionHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(advanceSoloQuestionConfig, deps);
}
