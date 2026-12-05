import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { advanceSoloQuestionConfig } from './handler.ts';

serveAuthenticatedRpc(advanceSoloQuestionConfig);
