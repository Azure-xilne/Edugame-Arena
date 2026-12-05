import { useCallback, useEffect, useState } from 'react';
import { AssignmentListView, copyTextToClipboard } from '../../features/assignments';
import {
  AssignmentServiceError,
  assignmentService,
  type TeacherAssignmentSummary,
} from '../../services/assignments';
import type { AssignmentStatus } from '../../services/supabase/types';

export function TeacherAssignmentsPage() {
  const [assignments, setAssignments] = useState<TeacherAssignmentSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [requiredDashboardAction, setRequiredDashboardAction] = useState<string | undefined>();
  const [statusFilter, setStatusFilter] = useState<'all' | AssignmentStatus>('all');
  const [copiedAssignmentId, setCopiedAssignmentId] = useState<string | null>(null);
  const [busyAssignmentId, setBusyAssignmentId] = useState<string | null>(null);
  const [pendingArchiveId, setPendingArchiveId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: 'ready' | 'warning';
    title: string;
    description: string;
  } | null>(null);

  const loadAssignments = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    setRequiredDashboardAction(undefined);
    try {
      const list = await assignmentService.listTeacherAssignments();
      setAssignments(list);
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        setLoadError(error.message);
        setRequiredDashboardAction(error.requiredDashboardAction);
      } else {
        setLoadError(error instanceof Error ? error.message : 'Unable to load assignments.');
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    assignmentService
      .listTeacherAssignments()
      .then((list) => {
        if (!active) return;
        setAssignments(list);
        setLoadError(null);
        setRequiredDashboardAction(undefined);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof AssignmentServiceError) {
          setLoadError(error.message);
          setRequiredDashboardAction(error.requiredDashboardAction);
        } else {
          setLoadError(error instanceof Error ? error.message : 'Unable to load assignments.');
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleCopyCode = async (assignment: TeacherAssignmentSummary) => {
    const res = await copyTextToClipboard(assignment.assignmentCode);
    setCopiedAssignmentId(res.ok ? assignment.id : null);
    setActionFeedback({
      tone: res.ok ? 'ready' : 'warning',
      title: res.ok ? 'Assignment Code Copied' : 'Clipboard Notice',
      description: res.message,
    });
  };

  const handleStatusTransition = async (
    assignment: TeacherAssignmentSummary,
    targetStatus: AssignmentStatus,
  ) => {
    setBusyAssignmentId(assignment.id);
    setActionFeedback(null);
    try {
      const updated = await assignmentService.updateAssignmentStatus({
        assignmentId: assignment.id,
        status: targetStatus,
      });

      setAssignments((prev) =>
        prev.map((item) =>
          item.id === updated.assignmentId
            ? { ...item, status: updated.status, updatedAt: updated.updatedAt }
            : item,
        ),
      );
      setPendingArchiveId(null);
      setActionFeedback({
        tone: 'ready',
        title: `Assignment ${updated.status === 'archived' ? 'Archived' : 'Closed'}`,
        description: `"${assignment.title}" is now ${updated.status}.`,
      });
    } catch (error) {
      setPendingArchiveId(null);
      setActionFeedback({
        tone: 'warning',
        title: 'Status Update Failed',
        description: error instanceof Error ? error.message : 'Unable to update assignment status.',
      });
    } finally {
      setBusyAssignmentId(null);
    }
  };

  return (
    <AssignmentListView
      isLoading={isLoading}
      loadError={loadError}
      requiredDashboardAction={requiredDashboardAction}
      assignments={assignments}
      statusFilter={statusFilter}
      copiedAssignmentId={copiedAssignmentId}
      busyAssignmentId={busyAssignmentId}
      pendingArchiveId={pendingArchiveId}
      actionFeedback={actionFeedback}
      onChangeStatusFilter={setStatusFilter}
      onRetry={loadAssignments}
      onCopyCode={handleCopyCode}
      onCloseAssignment={(assignment) => handleStatusTransition(assignment, 'closed')}
      onRequestArchive={(id) => setPendingArchiveId(id)}
      onCancelArchive={() => setPendingArchiveId(null)}
      onConfirmArchive={(assignment) => handleStatusTransition(assignment, 'archived')}
    />
  );
}
