import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { optionalAvatarEmoji, optionalNickname, requireUuid } from '../_shared/validation.ts';

export const startAssignmentAttemptConfig: RpcHandlerConfig = {
  rpcName: 'start_assignment_attempt',
  buildRpcArgs(body, verifiedUserId) {
    const assignmentId = requireUuid(body.assignmentId, 'assignmentId');
    const nickname = optionalNickname(body.nickname);
    const avatarEmoji = optionalAvatarEmoji(body.avatarEmoji);

    return {
      p_actor_auth_id: verifiedUserId,
      p_assignment_id: assignmentId,
      p_nickname: nickname,
      p_avatar_emoji: avatarEmoji,
    };
  },
};

export function createStartAssignmentAttemptHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(startAssignmentAttemptConfig, deps);
}
