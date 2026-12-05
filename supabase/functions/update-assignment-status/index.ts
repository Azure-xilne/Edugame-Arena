import { serveAuthenticatedRpc } from '../_shared/denoEntrypoint.ts';
import { updateAssignmentStatusConfig } from './handler.ts';

serveAuthenticatedRpc(updateAssignmentStatusConfig);
