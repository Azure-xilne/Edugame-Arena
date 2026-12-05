import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { startAssignmentAttemptConfig } from './handler.ts';

serveAuthenticatedRpc(startAssignmentAttemptConfig);
