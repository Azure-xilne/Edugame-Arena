import {
  Archive,
  Calendar,
  Check,
  ClipboardCopy,
  Clock,
  Eye,
  FileText,
  FolderPlus,
  Lock,
  PlusCircle,
  RefreshCw,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import type { TeacherAssignmentSummary } from '../../services/assignments';
import type { AssignmentStatus } from '../../services/supabase/types';
import { formatAssignmentCodeDisplay } from '../../utils/assignmentCode';
import { formatShortDateTime } from '../../utils/format';
import { AssignmentStatusBadge } from './AssignmentStatusBadge';
import { canTransitionAssignmentStatus } from './assignmentValidation';

export interface AssignmentListViewProps {
  isLoading: boolean;
  loadError: string | null;
  requiredDashboardAction?: string;
  assignments: TeacherAssignmentSummary[];
  statusFilter: 'all' | AssignmentStatus;
  copiedAssignmentId: string | null;
  busyAssignmentId: string | null;
  pendingArchiveId: string | null;
  actionFeedback: { tone: 'ready' | 'warning'; title: string; description: string } | null;
  onChangeStatusFilter: (next: 'all' | AssignmentStatus) => void;
  onRetry: () => void;
  onCopyCode: (assignment: TeacherAssignmentSummary) => void;
  onCloseAssignment: (assignment: TeacherAssignmentSummary) => void;
  onRequestArchive: (assignmentId: string) => void;
  onCancelArchive: () => void;
  onConfirmArchive: (assignment: TeacherAssignmentSummary) => void;
}

export function AssignmentListView({
  isLoading,
  loadError,
  requiredDashboardAction,
  assignments,
  statusFilter,
  copiedAssignmentId,
  busyAssignmentId,
  pendingArchiveId,
  actionFeedback,
  onChangeStatusFilter,
  onRetry,
  onCopyCode,
  onCloseAssignment,
  onRequestArchive,
  onCancelArchive,
  onConfirmArchive,
}: AssignmentListViewProps) {
  const filteredAssignments =
    statusFilter === 'all'
      ? assignments
      : assignments.filter((item) => item.status === statusFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="blue">Teacher Assignment Hub</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Cloud Assignments</h1>
          <p className="text-sm text-[#4b5563]">
            Create 8-character solo assignment codes from cloud Ready Quick Quizzes, copy shareable
            codes, close active assignments, or archive finished assignments.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'md')}>
            Quiz Library
          </Link>
          <Link to="/teacher/assignments/new" className={getButtonClasses('purple', 'md')}>
            <PlusCircle className="h-4 w-4" />
            New Assignment
          </Link>
        </div>
      </div>

      {isLoading ? (
        <StatusNotice
          tone="info"
          title="Loading Teacher Assignments"
          description="Authenticating teacher session and reading owner-scoped assignments from Supabase..."
        />
      ) : null}

      {loadError ? (
        <StatusNotice
          tone="warning"
          title="Unable to Load Assignments"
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
      ) : null}

      {actionFeedback ? (
        <StatusNotice
          tone={actionFeedback.tone}
          title={actionFeedback.title}
          description={actionFeedback.description}
        />
      ) : null}

      {!isLoading && !loadError && assignments.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {(['all', 'active', 'closed', 'archived'] as const).map((tab) => (
              <Button
                key={tab}
                variant={statusFilter === tab ? 'purple' : 'ghost'}
                size="sm"
                onClick={() => onChangeStatusFilter(tab)}
              >
                {tab === 'all'
                  ? `All (${assignments.length})`
                  : `${tab.charAt(0).toUpperCase() + tab.slice(1)} (${assignments.filter((a) => a.status === tab).length})`}
              </Button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      ) : null}

      {!isLoading && !loadError && assignments.length === 0 ? (
        <Card accent="purple" className="py-12 text-center space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#ede9fe] text-[#7c3aed]">
            <FolderPlus className="h-7 w-7" />
          </div>
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-[#1e1b4b]">No Assignments Created Yet</h2>
            <p className="mx-auto max-w-md text-sm text-[#4b5563]">
              Select a Ready Quick Quiz from your cloud library to generate an 8-character
              assignment code with deadlines and attempt limits.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/teacher/assignments/new" className={getButtonClasses('purple', 'md')}>
              <PlusCircle className="h-4 w-4" />
              Create Your First Assignment
            </Link>
            <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'md')}>
              View Quiz Library
            </Link>
          </div>
        </Card>
      ) : null}

      {!isLoading && !loadError && assignments.length > 0 && filteredAssignments.length === 0 ? (
        <Card accent="blue" className="py-8 text-center space-y-3">
          <h2 className="text-lg font-bold text-[#1e1b4b]">No {statusFilter} assignments found</h2>
          <Button variant="outline" size="sm" onClick={() => onChangeStatusFilter('all')}>
            Show All Assignments
          </Button>
        </Card>
      ) : null}

      {!isLoading && filteredAssignments.length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredAssignments.map((assignment) => {
            const isBusy = busyAssignmentId === assignment.id;
            const isCopied = copiedAssignmentId === assignment.id;
            const isConfirmingArchive = pendingArchiveId === assignment.id;
            const canClose = canTransitionAssignmentStatus(assignment.status, 'closed');
            const canArchive = canTransitionAssignmentStatus(assignment.status, 'archived');

            return (
              <Card
                key={assignment.id}
                accent={
                  assignment.status === 'active'
                    ? 'purple'
                    : assignment.status === 'closed'
                      ? 'yellow'
                      : 'none'
                }
                className="flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <AssignmentStatusBadge status={assignment.status} />
                    <div className="flex items-center gap-2">
                      <span
                        className="rounded-xl border border-[#ddd6fe] bg-[#faf9ff] px-2.5 py-1 font-mono text-xs font-extrabold tracking-wider text-[#5b21b6]"
                        title={`Display format: ${formatAssignmentCodeDisplay(assignment.assignmentCode)}`}
                      >
                        {assignment.assignmentCode}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onCopyCode(assignment)}
                        disabled={isBusy}
                      >
                        {isCopied ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <ClipboardCopy className="h-3.5 w-3.5" />
                        )}
                        {isCopied ? 'Copied' : 'Copy Code'}
                      </Button>
                    </div>
                  </div>

                  <div>
                    <h2 className="text-xl font-bold text-[#1e1b4b]">{assignment.title}</h2>
                    <p className="text-xs font-semibold text-[#4b5563]">
                      Quiz: {assignment.quizTitle} &middot;{' '}
                      <span className="inline-flex items-center gap-1">
                        <FileText className="h-3 w-3" />
                        {assignment.questionCount}{' '}
                        {assignment.questionCount === 1 ? 'question' : 'questions'}
                      </span>
                    </p>
                  </div>

                  <div className="grid gap-1.5 text-xs font-medium text-[#4b5563] sm:grid-cols-2">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" />
                      Created {formatShortDateTime(assignment.createdAt)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5" />
                      Opens {formatShortDateTime(assignment.availableFrom)}
                    </span>
                    <span>
                      Due:{' '}
                      {assignment.dueAt ? formatShortDateTime(assignment.dueAt) : 'No deadline'}
                    </span>
                    <span>
                      Max attempts:{' '}
                      {assignment.maxAttempts === null ? 'Unlimited' : assignment.maxAttempts}
                    </span>
                  </div>
                </div>

                {isConfirmingArchive ? (
                  <div className="rounded-2xl border-2 border-[#fecdd3] bg-[#fff1f2] p-3.5 space-y-2.5">
                    <p className="text-xs font-bold text-[#be123c]">
                      Archive &ldquo;{assignment.title}&rdquo;? Archived assignments cannot be
                      reopened later.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="coral"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => onConfirmArchive(assignment)}
                      >
                        {isBusy ? 'Archiving...' : 'Confirm Archive'}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={onCancelArchive}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#f3f1ff]">
                    <div className="flex flex-wrap gap-2">
                      <Link
                        to={`/teacher/assignments/${encodeURIComponent(assignment.id)}`}
                        className={getButtonClasses('purple', 'sm')}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Details
                      </Link>
                      {canClose ? (
                        <Button
                          variant="yellow"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => onCloseAssignment(assignment)}
                        >
                          <Lock className="h-3.5 w-3.5" />
                          {isBusy ? 'Closing...' : 'Close'}
                        </Button>
                      ) : null}
                      {canArchive ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => onRequestArchive(assignment.id)}
                        >
                          <Archive className="h-3.5 w-3.5" />
                          Archive
                        </Button>
                      ) : null}
                    </div>

                    {assignment.status === 'archived' ? (
                      <span className="text-[11px] font-bold text-[#4b5563]">
                        Terminal &middot; Cannot reopen
                      </span>
                    ) : assignment.status === 'closed' ? (
                      <span className="text-[11px] font-bold text-[#854d0e]">
                        Closed to new attempts
                      </span>
                    ) : null}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
