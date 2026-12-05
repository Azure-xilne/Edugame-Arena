import { Badge, type BadgeTone } from '../../components/ui';
import type { AssignmentStatus } from '../../services/supabase/types';

const STATUS_DISPLAY: Record<AssignmentStatus, { label: string; tone: BadgeTone }> = {
  active: { label: 'Active', tone: 'success' },
  closed: { label: 'Closed', tone: 'yellow' },
  archived: { label: 'Archived', tone: 'neutral' },
};

export function AssignmentStatusBadge({ status }: { status: AssignmentStatus }) {
  const display = STATUS_DISPLAY[status];
  return <Badge tone={display.tone}>{display.label}</Badge>;
}
