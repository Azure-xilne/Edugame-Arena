import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AssignmentDetailView, copyTextToClipboard } from '../../features/assignments';
import {
  AssignmentServiceError,
  assignmentService,
  type GetAssignmentResultsResult,
  type TeacherAssignmentSummary,
} from '../../services/assignments';
import type { AssignmentStatus } from '../../services/supabase/types';

export function TeacherAssignmentDetailPage() {
  const { assignmentId } = useParams<{ assignmentId: string }>();

  const [assignment, setAssignment] = useState<TeacherAssignmentSummary | null>(null);
  const [resultsOverview, setResultsOverview] = useState<GetAssignmentResultsResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [requiredDashboardAction, setRequiredDashboardAction] = useState<string | undefined>();
  const [isLoadingResults, setIsLoadingResults] = useState(true);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [resultsDashboardAction, setResultsDashboardAction] = useState<string | undefined>();
  const [copiedCode, setCopiedCode] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [isMutatingStatus, setIsMutatingStatus] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: 'ready' | 'warning';
    title: string;
    description: string;
  } | null>(null);

  const loadResultsOnly = useCallback(async (targetId: string) => {
    setIsLoadingResults(true);
    setResultsError(null);
    setResultsDashboardAction(undefined);
    try {
      const results = await assignmentService.getAssignmentResults(targetId);
      setResultsOverview(results);
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        setResultsError(error.message);
        setResultsDashboardAction(error.requiredDashboardAction);
      } else {
        setResultsError(
          error instanceof Error ? error.message : 'Unable to load assignment results.',
        );
      }
    } finally {
      setIsLoadingResults(false);
    }
  }, []);

  const fetchDetailAndResults = useCallback(async (targetId: string) => {
    const detail = await assignmentService.getTeacherAssignmentDetail(targetId);
    if (!detail) {
      return {
        detail: null,
        results: null as GetAssignmentResultsResult | null,
        resultsErrorMessage: null as string | null,
        resultsAction: undefined as string | undefined,
      };
    }

    try {
      const results = await assignmentService.getAssignmentResults(targetId);
      return {
        detail,
        results,
        resultsErrorMessage: null as string | null,
        resultsAction: undefined as string | undefined,
      };
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        return {
          detail,
          results: null as GetAssignmentResultsResult | null,
          resultsErrorMessage: error.message,
          resultsAction: error.requiredDashboardAction,
        };
      }
      return {
        detail,
        results: null as GetAssignmentResultsResult | null,
        resultsErrorMessage:
          error instanceof Error ? error.message : 'Unable to load assignment results.',
        resultsAction: undefined as string | undefined,
      };
    }
  }, []);

  const reloadDetail = useCallback(async () => {
    if (!assignmentId) {
      setAssignment(null);
      setResultsOverview(null);
      setIsLoading(false);
      setIsLoadingResults(false);
      return;
    }

    setIsLoading(true);
    setIsLoadingResults(true);
    setLoadError(null);
    setRequiredDashboardAction(undefined);
    setResultsError(null);
    setResultsDashboardAction(undefined);

    try {
      const { detail, results, resultsErrorMessage, resultsAction } =
        await fetchDetailAndResults(assignmentId);
      setAssignment(detail);
      setResultsOverview(results);
      setResultsError(resultsErrorMessage);
      setResultsDashboardAction(resultsAction);
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        setLoadError(error.message);
        setRequiredDashboardAction(error.requiredDashboardAction);
      } else {
        setLoadError(error instanceof Error ? error.message : 'Unable to load assignment details.');
      }
    } finally {
      setIsLoading(false);
      setIsLoadingResults(false);
    }
  }, [assignmentId, fetchDetailAndResults]);

  useEffect(() => {
    if (!assignmentId) return;

    let active = true;
    fetchDetailAndResults(assignmentId)
      .then(({ detail, results, resultsErrorMessage, resultsAction }) => {
        if (!active) return;
        setAssignment(detail);
        setResultsOverview(results);
        setLoadError(null);
        setRequiredDashboardAction(undefined);
        setResultsError(resultsErrorMessage);
        setResultsDashboardAction(resultsAction);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof AssignmentServiceError) {
          setLoadError(error.message);
          setRequiredDashboardAction(error.requiredDashboardAction);
        } else {
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load assignment details.',
          );
        }
      })
      .finally(() => {
        if (active) {
          setIsLoading(false);
          setIsLoadingResults(false);
        }
      });

    return () => {
      active = false;
    };
  }, [assignmentId, fetchDetailAndResults]);

  const handleRetryResults = useCallback(() => {
    if (!assignmentId || isLoadingResults) return;
    void loadResultsOnly(assignmentId);
  }, [assignmentId, isLoadingResults, loadResultsOnly]);

  const handleCopyCode = async (code: string) => {
    const res = await copyTextToClipboard(code);
    setCopiedCode(res.ok);
    setCopyMessage(res.message);
  };

  const handleStatusTransition = async (targetStatus: AssignmentStatus) => {
    if (!assignment || isMutatingStatus) return;

    setIsMutatingStatus(true);
    setActionFeedback(null);
    try {
      const updated = await assignmentService.updateAssignmentStatus({
        assignmentId: assignment.id,
        status: targetStatus,
      });

      setAssignment((prev) =>
        prev ? { ...prev, status: updated.status, updatedAt: updated.updatedAt } : prev,
      );
      setConfirmingArchive(false);
      setActionFeedback({
        tone: 'ready',
        title: `Assignment ${updated.status === 'archived' ? 'Archived' : 'Closed'}`,
        description: `Status updated to "${updated.status}".`,
      });
    } catch (error) {
      setConfirmingArchive(false);
      setActionFeedback({
        tone: 'warning',
        title: 'Status Update Failed',
        description: error instanceof Error ? error.message : 'Unable to update assignment status.',
      });
    } finally {
      setIsMutatingStatus(false);
    }
  };

  return (
    <AssignmentDetailView
      isLoading={Boolean(assignmentId) && isLoading}
      loadError={loadError}
      requiredDashboardAction={requiredDashboardAction}
      assignment={assignment}
      resultsOverview={resultsOverview}
      isLoadingResults={Boolean(assignmentId) && isLoadingResults}
      resultsError={resultsError}
      resultsDashboardAction={resultsDashboardAction}
      copiedCode={copiedCode}
      copyMessage={copyMessage}
      isMutatingStatus={isMutatingStatus}
      confirmingArchive={confirmingArchive}
      actionFeedback={actionFeedback}
      onRetry={reloadDetail}
      onRetryResults={handleRetryResults}
      onCopyCode={handleCopyCode}
      onCloseAssignment={() => handleStatusTransition('closed')}
      onRequestArchive={() => setConfirmingArchive(true)}
      onCancelArchive={() => setConfirmingArchive(false)}
      onConfirmArchive={() => handleStatusTransition('archived')}
    />
  );
}
