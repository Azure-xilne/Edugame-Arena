import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { submitSoloAnswerConfig } from './handler.ts';

serveAuthenticatedRpc(submitSoloAnswerConfig);
