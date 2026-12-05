import {
  Archive,
  ArrowLeft,
  Calendar,
  Check,
  ClipboardCopy,
  Clock,
  FileText,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import type {
  GetAssignmentResultsResult,
  TeacherAssignmentSummary,
} from '../../services/assignments';
import { formatAssignmentCodeDisplay } from '../../utils/assignmentCode';
import { formatShortDateTime } from '../../utils/format';
import { AssignmentResultsSection } from './AssignmentResultsSection';
import { AssignmentStatusBadge } from './AssignmentStatusBadge';
import { canTransitionAssignmentStatus } from './assignmentValidation';

export interface AssignmentDetailViewProps {
  isLoading: boolean;
  loadError: string | null;
  requiredDashboardAction?: string;
  assignment: TeacherAssignmentSummary | null;
  resultsOverview: GetAssignmentResultsResult | null;
  isLoadingResults: boolean;
  resultsError: string | null;
  resultsDashboardAction?: string;
  copiedCode: boolean;
  copyMessage: string | null;
  isMutatingStatus: boolean;
  confirmingArchive: boolean;
  actionFeedback: { tone: 'ready' | 'warning'; title: string; description: string } | null;
  onRetry: () => void;
  onRetryResults: () => void;
  onCopyCode: (code: string) => void;
  onCloseAssignment: () => void;
  onRequestArchive: () => void;
  onCancelArchive: () => void;
  onConfirmArchive: () => void;
}

export function AssignmentDetailView({
  isLoading,
  loadError,
  requiredDashboardAction,
  assignment,
  resultsOverview,
  isLoadingResults,
  resultsError,
  resultsDashboardAction,
  copiedCode,
  copyMessage,
  isMutatingStatus,
  confirmingArchive,
  actionFeedback,
  onRetry,
  onRetryResults,
  onCopyCode,
  onCloseAssignment,
  onRequestArchive,
  onCancelArchive,
  onConfirmArchive,
}: AssignmentDetailViewProps) {
  if (isLoading) {
    return (
      <StatusNotice
        tone="info"
        title="Loading Assignment Details"
        description="Fetching assignment metadata from Supabase..."
      />
    );
  }

  if (loadError) {
    return (
      <div className="space-y-4">
        <StatusNotice
          tone="warning"
          title="Unable to Load Assignment"
          description={
            requiredDashboardAction ? `${loadError} ${requiredDashboardAction}` : loadError
          }
          action={
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          }
        />
        <Link to="/teacher/assignments" className={getButtonClasses('outline', 'md')}>
          <ArrowLeft className="h-4 w-4" />
          Back to Assignments
        </Link>
      </div>
    );
  }

  if (!assignment) {
    return (
      <Card accent="coral" className="mx-auto max-w-xl space-y-4">
        <Badge tone="coral">Assignment Not Found</Badge>
        <h1 className="text-2xl font-bold text-[#1e1b4b]">Unable to Open Assignment</h1>
        <p className="text-sm text-[#4b5563]">
          This assignment does not exist or belongs to another teacher account.
        </p>
        <Link to="/teacher/assignments" className={getButtonClasses('purple', 'md')}>
          Back to Assignments
        </Link>
      </Card>
    );
  }

  const canClose = canTransitionAssignmentStatus(assignment.status, 'closed');
  const canArchive = canTransitionAssignmentStatus(assignment.status, 'archived');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <AssignmentStatusBadge status={assignment.status} />
            <Badge tone="blue">Assignment Details</Badge>
          </div>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">{assignment.title}</h1>
          <p className="text-sm text-[#4b5563]">
            Quiz: <strong>{assignment.quizTitle}</strong> &middot; {assignment.questionCount}{' '}
            question(s)
          </p>
        </div>

        <Link to="/teacher/assignments" className={getButtonClasses('outline', 'md')}>
          <ArrowLeft className="h-4 w-4" />
          All Assignments
        </Link>
      </div>

      {actionFeedback ? (
        <StatusNotice
          tone={actionFeedback.tone}
          title={actionFeedback.title}
          description={actionFeedback.description}
        />
      ) : null}

      <Card accent="purple" className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-xs font-extrabold uppercase tracking-wider text-[#5b21b6]">
              Assignment Access Code
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <span className="rounded-2xl border-2 border-[#ddd6fe] bg-[#faf9ff] px-4 py-2 font-mono text-2xl font-extrabold tracking-widest text-[#1e1b4b]">
                {assignment.assignmentCode}
              </span>
              <span className="text-xs font-semibold text-[#4b5563]">
                {formatAssignmentCodeDisplay(assignment.assignmentCode)}
              </span>
            </div>
          </div>

          <Button variant="yellow" size="md" onClick={() => onCopyCode(assignment.assignmentCode)}>
            {copiedCode ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />}
            {copiedCode ? 'Copied Code' : 'Copy Code'}
          </Button>
        </div>

        {copyMessage ? (
          <p className="text-xs font-bold text-emerald-700" role="status">
            {copyMessage}
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 pt-3 border-t border-[#f3f1ff] text-xs font-semibold text-[#4b5563]">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 uppercase tracking-wider text-[11px]">
              <Clock className="h-3.5 w-3.5" />
              Created
            </span>
            <p className="text-sm font-bold text-[#1e1b4b]">
              {formatShortDateTime(assignment.createdAt)}
            </p>
          </div>
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 uppercase tracking-wider text-[11px]">
              <Calendar className="h-3.5 w-3.5" />
              Available From
            </span>
            <p className="text-sm font-bold text-[#1e1b4b]">
              {formatShortDateTime(assignment.availableFrom)}
            </p>
          </div>
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 uppercase tracking-wider text-[11px]">
              <Calendar className="h-3.5 w-3.5" />
              Due Date
            </span>
            <p className="text-sm font-bold text-[#1e1b4b]">
              {assignment.dueAt ? formatShortDateTime(assignment.dueAt) : 'No deadline'}
            </p>
          </div>
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 uppercase tracking-wider text-[11px]">
              <FileText className="h-3.5 w-3.5" />
              Max Attempts
            </span>
            <p className="text-sm font-bold text-[#1e1b4b]">
              {assignment.maxAttempts === null
                ? 'Unlimited'
                : `${assignment.maxAttempts} attempt(s)`}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] p-4 space-y-2">
          <p className="text-xs font-extrabold uppercase tracking-wider text-[#4b5563]">
            Configured Solo Gameplay Rules
          </p>
          <div className="flex flex-wrap gap-2 text-xs font-bold">
            <Badge tone={assignment.settings.enforceQuestionTimer ? 'purple' : 'neutral'}>
              Timer: {assignment.settings.enforceQuestionTimer ? 'Enforced' : 'Self-paced'}
            </Badge>
            <Badge tone={assignment.settings.enableSpeedBonus ? 'purple' : 'neutral'}>
              Speed Bonus: {assignment.settings.enableSpeedBonus ? 'On' : 'Off'}
            </Badge>
            <Badge tone={assignment.settings.enableStreakBonus ? 'purple' : 'neutral'}>
              Streak Bonus: {assignment.settings.enableStreakBonus ? 'On' : 'Off'}
            </Badge>
            <Badge tone={assignment.settings.shuffleQuestions ? 'blue' : 'neutral'}>
              Shuffle Questions: {assignment.settings.shuffleQuestions ? 'Yes' : 'No'}
            </Badge>
            <Badge tone={assignment.settings.shuffleOptions ? 'blue' : 'neutral'}>
              Shuffle Options: {assignment.settings.shuffleOptions ? 'Yes' : 'No'}
            </Badge>
          </div>
        </div>

        {confirmingArchive ? (
          <div className="rounded-2xl border-2 border-[#fecdd3] bg-[#fff1f2] p-4 space-y-3">
            <p className="text-sm font-bold text-[#be123c]">
              Archive &ldquo;{assignment.title}&rdquo;? Archived assignments cannot be reopened, and
              students cannot open or start them.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="coral"
                size="sm"
                disabled={isMutatingStatus}
                onClick={onConfirmArchive}
              >
                {isMutatingStatus ? 'Archiving...' : 'Confirm Archive'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={isMutatingStatus}
                onClick={onCancelArchive}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#f3f1ff]">
            <p className="text-xs font-semibold text-[#4b5563]">
              {assignment.status === 'archived'
                ? 'This assignment is archived and cannot be reopened.'
                : assignment.status === 'closed'
                  ? 'Closed assignments cannot accept new student attempts.'
                  : 'Closing an active assignment prevents new student attempts.'}
            </p>

            <div className="flex flex-wrap gap-2">
              {canClose ? (
                <Button
                  variant="yellow"
                  size="sm"
                  disabled={isMutatingStatus}
                  onClick={onCloseAssignment}
                >
                  <Lock className="h-3.5 w-3.5" />
                  {isMutatingStatus ? 'Closing...' : 'Close Assignment'}
                </Button>
              ) : null}
              {canArchive ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isMutatingStatus}
                  onClick={onRequestArchive}
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive Assignment
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </Card>

      <AssignmentResultsSection
        assignmentCode={assignment.assignmentCode}
        resultsOverview={resultsOverview}
        isLoadingResults={isLoadingResults}
        resultsError={resultsError}
        requiredDashboardAction={resultsDashboardAction}
        onRetryResults={onRetryResults}
      />
    </div>
  );
}
