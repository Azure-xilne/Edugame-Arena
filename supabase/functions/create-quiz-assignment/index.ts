import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { createQuizAssignmentConfig } from './handler.ts';

serveAuthenticatedRpc(createQuizAssignmentConfig);
