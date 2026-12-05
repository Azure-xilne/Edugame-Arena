import { Award, CheckCircle2, Clock, Flame, Home, RotateCcw, XCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { formatScore, formatShortDateTime } from '../../utils/format';
import type { SoloCompletionSummary } from './soloStateHelpers';

export interface SoloResultsViewProps {
  completion: SoloCompletionSummary;
}

export function SoloResultsView({ completion }: SoloResultsViewProps) {
  const isExpired = completion.status === 'expired';

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone={isExpired ? 'coral' : 'success'}>
            {isExpired ? (
              <XCircle className="h-3.5 w-3.5" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            Status: {isExpired ? 'Expired / Terminated' : 'Completed'}
          </Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">
            {completion.assignmentTitle || 'Solo Assignment Summary'}
          </h1>
          {completion.completedAt ? (
            <p className="text-xs font-semibold text-[#4b5563]">
              Finalized {formatShortDateTime(completion.completedAt)}
            </p>
          ) : null}
        </div>

        <Link to="/" className={getButtonClasses('outline', 'sm')}>
          <Home className="h-4 w-4" />
          Return Home
        </Link>
      </div>

      {isExpired ? (
        <StatusNotice
          tone="warning"
          title="Solo Attempt Expired"
          description="This solo attempt was closed or expired before completion."
        />
      ) : (
        <StatusNotice
          tone="ready"
          title="Attempt Completed"
          description="Your answers and final score have been recorded cleanly by the server."
        />
      )}

      {!isExpired ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {typeof completion.totalScore === 'number' ? (
            <Card accent="purple" className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#5b21b6]">
                <Award className="h-4 w-4" />
                Final Score
              </span>
              <p className="font-display text-3xl font-bold text-[#1e1b4b]">
                {formatScore(completion.totalScore)} pts
              </p>
            </Card>
          ) : null}

          {typeof completion.accuracyPercent === 'number' ? (
            <Card accent="blue" className="space-y-1">
              <span className="text-xs font-bold uppercase tracking-wider text-[#1d4ed8]">
                Accuracy
              </span>
              <p className="font-display text-3xl font-bold text-[#1e1b4b]">
                {completion.accuracyPercent}%
              </p>
            </Card>
          ) : null}

          {typeof completion.correctCount === 'number' &&
          typeof completion.answeredCount === 'number' ? (
            <Card accent="yellow" className="space-y-1">
              <span className="text-xs font-bold uppercase tracking-wider text-[#854d0e]">
                Questions Answered
              </span>
              <p className="font-display text-2xl font-bold text-[#1e1b4b]">
                {completion.correctCount} correct / {completion.answeredCount} answered
                {typeof completion.totalQuestions === 'number'
                  ? ` (${completion.totalQuestions} total)`
                  : ''}
              </p>
            </Card>
          ) : null}

          {typeof completion.maxStreak === 'number' ||
          typeof completion.averageResponseTimeMs === 'number' ? (
            <Card accent="coral" className="space-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#be123c]">
                <Flame className="h-4 w-4" />
                Performance Pace
              </span>
              <p className="text-base font-bold text-[#1e1b4b]">
                {typeof completion.maxStreak === 'number'
                  ? `Max Streak: ${completion.maxStreak}`
                  : ''}
                {typeof completion.maxStreak === 'number' &&
                typeof completion.averageResponseTimeMs === 'number'
                  ? ' · '
                  : ''}
                {typeof completion.averageResponseTimeMs === 'number' ? (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    Avg {(completion.averageResponseTimeMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
              </p>
            </Card>
          ) : null}
        </div>
      ) : null}

      {completion.review ? (
        <Card accent="blue" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[#1e1b4b]">Final Question Review</h2>
            <Badge tone={completion.review.isCorrect ? 'success' : 'coral'}>
              {completion.review.isCorrect ? 'Correct' : 'Incorrect'}
            </Badge>
          </div>
          <p className="text-xs font-semibold text-[#4b5563]">
            Points awarded on final question: {formatScore(completion.review.totalPointsAwarded)}{' '}
            pts
          </p>
          {completion.review.explanation ? (
            <p className="text-sm text-[#1e1b4b]">{completion.review.explanation}</p>
          ) : null}
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <Link to="/solo" className={getButtonClasses('purple', 'md')}>
          <RotateCcw className="h-4 w-4" />
          Open Another Assignment
        </Link>
        <Link to="/" className={getButtonClasses('outline', 'md')}>
          <Home className="h-4 w-4" />
          Return to Arena Home
        </Link>
      </div>
    </div>
  );
}
