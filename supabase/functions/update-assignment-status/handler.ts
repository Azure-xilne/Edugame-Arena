import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { requireAssignmentStatus, requireUuid } from '../_shared/validation.ts';

export const updateAssignmentStatusConfig: RpcHandlerConfig = {
  rpcName: 'update_assignment_status',
  buildRpcArgs(body, verifiedUserId) {
    const assignmentId = requireUuid(body.assignmentId, 'assignmentId');
    const status = requireAssignmentStatus(body.status);

    return {
      p_actor_auth_id: verifiedUserId,
      p_assignment_id: assignmentId,
      p_status: status,
    };
  },
};

export function createUpdateAssignmentStatusHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(updateAssignmentStatusConfig, deps);
}
