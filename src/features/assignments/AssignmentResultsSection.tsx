import { BarChart3, Clock, RefreshCw, Users } from 'lucide-react';
import { Badge, Button, Card, StatusNotice } from '../../components/ui';
import type {
  AssignmentAttemptResultRow,
  GetAssignmentResultsResult,
} from '../../services/assignments';
import type { EnginePhase, SoloAttemptStatus } from '../../services/supabase/types';
import { formatAssignmentCodeDisplay } from '../../utils/assignmentCode';
import { formatScore, formatShortDateTime } from '../../utils/format';

export interface AssignmentResultsSectionProps {
  assignmentCode: string;
  resultsOverview: GetAssignmentResultsResult | null;
  isLoadingResults: boolean;
  resultsError: string | null;
  requiredDashboardAction?: string;
  onRetryResults: () => void;
}

function getAttemptStatusDisplay(status: SoloAttemptStatus): {
  label: string;
  tone: 'success' | 'blue' | 'coral';
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', tone: 'success' };
    case 'expired':
      return { label: 'Expired', tone: 'coral' };
    case 'in_progress':
      return { label: 'In Progress', tone: 'blue' };
  }
}

function formatEnginePhaseLabel(phase: EnginePhase): string {
  switch (phase) {
    case 'idle':
      return 'Idle';
    case 'lobby':
      return 'Lobby';
    case 'countdown':
      return 'Countdown';
    case 'question_active':
      return 'Question Active';
    case 'question_review':
      return 'Question Review';
    case 'leaderboard':
      return 'Leaderboard';
    case 'finished':
      return 'Finished';
  }
}

function formatAttemptProgress(row: AssignmentAttemptResultRow): string {
  if (row.totalQuestions <= 0) {
    return '0 questions';
  }
  if (row.status === 'completed' || row.phase === 'finished') {
    return `${row.totalQuestions} / ${row.totalQuestions} questions`;
  }
  const activeQuestion = Math.min(Math.max(row.currentQuestionIndex + 1, 1), row.totalQuestions);
  return `Question ${activeQuestion} of ${row.totalQuestions}`;
}

export function AssignmentResultsSection({
  assignmentCode,
  resultsOverview,
  isLoadingResults,
  resultsError,
  requiredDashboardAction,
  onRetryResults,
}: AssignmentResultsSectionProps) {
  const displayCode = formatAssignmentCodeDisplay(
    resultsOverview?.assignmentCode ?? assignmentCode,
  );

  return (
    <Card accent="blue" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-5 w-5 text-[#2563eb]" />
          <h2 className="text-xl font-bold text-[#1e1b4b]">Student Results</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resultsOverview ? (
            <Badge tone="blue">
              {resultsOverview.totalAttempts} total &middot; {resultsOverview.completedAttempts}{' '}
              completed
            </Badge>
          ) : null}
          <Button variant="outline" size="sm" disabled={isLoadingResults} onClick={onRetryResults}>
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingResults ? 'animate-spin' : ''}`} />
            {isLoadingResults ? 'Refreshing...' : 'Refresh Results'}
          </Button>
        </div>
      </div>

      {isLoadingResults && !resultsOverview ? (
        <div className="rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] p-6 text-center space-y-2">
          <p className="text-sm font-bold text-[#1e1b4b]">Loading Student Results</p>
          <p className="text-xs font-medium text-[#4b5563]">
            Fetching assignment attempts from Supabase...
          </p>
        </div>
      ) : resultsError && !resultsOverview ? (
        <StatusNotice
          tone="warning"
          title="Unable to Load Student Results"
          description={
            requiredDashboardAction ? `${resultsError} ${requiredDashboardAction}` : resultsError
          }
          action={
            <Button variant="outline" size="sm" onClick={onRetryResults}>
              Retry Results
            </Button>
          }
        />
      ) : resultsOverview ? (
        <>
          {resultsError ? (
            <StatusNotice
              tone="warning"
              title="Results Refresh Failed"
              description={resultsError}
              action={
                <Button variant="outline" size="sm" onClick={onRetryResults}>
                  Retry Results
                </Button>
              }
            />
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] px-4 py-3">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#6b7280]">
                Total Attempts
              </p>
              <p className="mt-1 text-2xl font-extrabold text-[#1e1b4b]">
                {resultsOverview.totalAttempts}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] px-4 py-3">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#6b7280]">
                Completed Attempts
              </p>
              <p className="mt-1 text-2xl font-extrabold text-[#059669]">
                {resultsOverview.completedAttempts}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] px-4 py-3">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#6b7280]">
                Attempt Limit
              </p>
              <p className="mt-1 text-2xl font-extrabold text-[#1e1b4b]">
                {resultsOverview.maxAttempts === null
                  ? 'Unlimited'
                  : `${resultsOverview.maxAttempts}`}
              </p>
            </div>
          </div>

          {resultsOverview.attempts.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-[#ddd6fe] bg-[#faf9ff] p-8 text-center space-y-2">
              <Users className="h-7 w-7 text-[#6d28d9] mx-auto" />
              <p className="text-base font-bold text-[#1e1b4b]">No Student Attempts Yet</p>
              <p className="text-xs font-medium text-[#4b5563] max-w-md mx-auto">
                Students who open this assignment using code{' '}
                <span className="font-mono font-bold text-[#1e1b4b]">{displayCode}</span> will
                appear here once they begin an attempt.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-[#e2ddf8]">
              <table className="min-w-full divide-y divide-[#ede9fe] text-left text-sm">
                <thead className="bg-[#f5f3ff] text-[11px] font-extrabold uppercase tracking-wider text-[#4b5563]">
                  <tr>
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Status &amp; Progress</th>
                    <th className="px-4 py-3">Score</th>
                    <th className="px-4 py-3">Correct / Answered</th>
                    <th className="px-4 py-3">Avg Response</th>
                    <th className="px-4 py-3">Timestamps</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f3f1ff] bg-white">
                  {resultsOverview.attempts.map((attempt) => {
                    const statusDisplay = getAttemptStatusDisplay(attempt.status);
                    const hasScoreSummary = attempt.totalScore !== null;
                    const hasCounts =
                      attempt.correctCount !== null && attempt.answeredCount !== null;

                    return (
                      <tr key={attempt.attemptId} className="align-top">
                        <td className="px-4 py-3">
                          <p className="font-bold text-[#1e1b4b]">{attempt.nickname}</p>
                          <p className="text-xs font-semibold text-[#6b7280]">
                            Attempt #{attempt.attemptNumber}
                          </p>
                        </td>

                        <td className="px-4 py-3 space-y-1">
                          <Badge tone={statusDisplay.tone}>{statusDisplay.label}</Badge>
                          <p className="text-xs font-semibold text-[#4b5563]">
                            {formatEnginePhaseLabel(attempt.phase)} &middot;{' '}
                            {formatAttemptProgress(attempt)}
                          </p>
                        </td>

                        <td className="px-4 py-3 font-extrabold text-[#1e1b4b]">
                          {hasScoreSummary && attempt.totalScore !== null ? (
                            formatScore(attempt.totalScore)
                          ) : (
                            <span className="text-xs font-semibold text-[#6b7280]">
                              Pending review
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs font-semibold text-[#1e1b4b]">
                          {hasCounts ? (
                            <>
                              <span>
                                {attempt.correctCount} / {attempt.totalQuestions} correct
                              </span>
                              <p className="text-[#6b7280] font-medium">
                                {attempt.answeredCount} answered
                              </p>
                            </>
                          ) : (
                            <span className="text-[#6b7280]">Hidden until review</span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs font-semibold text-[#1e1b4b]">
                          {attempt.averageResponseTimeMs !== null ? (
                            `${formatScore(attempt.averageResponseTimeMs)} ms`
                          ) : (
                            <span className="text-[#6b7280]">&mdash;</span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-xs text-[#4b5563] space-y-1">
                          <p className="inline-flex items-center gap-1 font-medium">
                            <Clock className="h-3.5 w-3.5 text-[#6d28d9]" />
                            Started {formatShortDateTime(attempt.startedAt)}
                          </p>
                          {attempt.completedAt ? (
                            <p className="font-semibold text-[#059669]">
                              Completed {formatShortDateTime(attempt.completedAt)}
                            </p>
                          ) : (
                            <p className="text-[#6b7280]">Not completed yet</p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <StatusNotice
          tone="info"
          title="Student Results Unavailable"
          description="Results could not be loaded for this assignment yet."
          action={
            <Button variant="outline" size="sm" onClick={onRetryResults}>
              Retry Results
            </Button>
          }
        />
      )}
    </Card>
  );
}
