import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { completeSoloAttemptConfig } from './handler.ts';

serveAuthenticatedRpc(completeSoloAttemptConfig);
