import {
  createAuthenticatedRpcHandler,
  type EdgeHandlerDependencies,
  type RpcHandlerConfig,
} from '../_shared/edgeHandler.ts';
import { requireUuid } from '../_shared/validation.ts';

export const submitSoloAnswerConfig: RpcHandlerConfig = {
  rpcName: 'submit_solo_answer',
  buildRpcArgs(body, verifiedUserId) {
    const attemptId = requireUuid(body.attemptId, 'attemptId');
    const sessionQuestionId = requireUuid(body.sessionQuestionId, 'sessionQuestionId');
    const submittedAnswer = requireUuid(body.submittedAnswer, 'submittedAnswer');

    return {
      p_actor_auth_id: verifiedUserId,
      p_attempt_id: attemptId,
      p_session_question_id: sessionQuestionId,
      p_submitted_answer: submittedAnswer,
    };
  },
};

export function createSubmitSoloAnswerHandler(deps: EdgeHandlerDependencies) {
  return createAuthenticatedRpcHandler(submitSoloAnswerConfig, deps);
}
