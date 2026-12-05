import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { requireUuid } from '../_shared/validation.ts';

export const completeSoloAttemptConfig: RpcHandlerConfig = {
  rpcName: 'complete_solo_attempt',
  buildRpcArgs(body, verifiedUserId) {
    const attemptId = requireUuid(body.attemptId, 'attemptId');

    return {
      p_actor_auth_id: verifiedUserId,
      p_attempt_id: attemptId,
    };
  },
};

export function createCompleteSoloAttemptHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(completeSoloAttemptConfig, deps);
}
