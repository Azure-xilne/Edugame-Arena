import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, StatusNotice } from '../../components/ui';
import { formatScore, formatSeconds } from '../../utils/format';
import {
  computeServerQuestionCountdown,
  isQuestionTimerEnabled,
  type ActiveSoloAttemptViewState,
} from './soloStateHelpers';

export interface SoloPlayViewProps {
  attempt: ActiveSoloAttemptViewState;
  selectedOptionId: string | null;
  nowMs: number;
  timerDeadlineHit: boolean;
  isSubmittingAnswer: boolean;
  isAdvancing: boolean;
  isCompleting: boolean;
  actionError: string | null;
  onSelectOption: (optionId: string) => void;
  onSubmitAnswer: () => void;
  onAdvanceQuestion: () => void;
  onCompleteAttempt: () => void;
  onRefreshState: () => void;
}

export function SoloPlayView({
  attempt,
  selectedOptionId,
  nowMs,
  timerDeadlineHit,
  isSubmittingAnswer,
  isAdvancing,
  isCompleting,
  actionError,
  onSelectOption,
  onSubmitAnswer,
  onAdvanceQuestion,
  onCompleteAttempt,
  onRefreshState,
}: SoloPlayViewProps) {
  const question = attempt.question;
  const isReviewPhase = attempt.phase === 'question_review' && attempt.review !== null;
  const isFinalQuestion = attempt.currentQuestionIndex + 1 >= attempt.totalQuestions;
  const timerEnabled = isQuestionTimerEnabled(
    { enforceQuestionTimer: attempt.enforceQuestionTimer },
    question,
  );
  const countdown = timerEnabled ? computeServerQuestionCountdown(question?.closesAt, nowMs) : null;
  const isQuestionTimedOut = Boolean(!isReviewPhase && (timerDeadlineHit || countdown?.isExpired));

  const progressPercent =
    attempt.totalQuestions > 0
      ? Math.min(
          100,
          Math.round(((attempt.currentQuestionIndex + 1) / attempt.totalQuestions) * 100),
        )
      : 0;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-3xl border-2 border-[#e2ddf8] bg-white p-5 sm:p-6 shadow-[0_10px_28px_-10px_rgba(109,40,217,0.14)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="purple">
                Question {attempt.currentQuestionIndex + 1} of {attempt.totalQuestions}
              </Badge>
              <Badge tone="neutral">Attempt #{attempt.attemptNumber}</Badge>
              {attempt.resumed ? <Badge tone="blue">Resumed</Badge> : null}
            </div>
            <h1 className="text-2xl font-bold text-[#1e1b4b]">
              {attempt.assignmentTitle || attempt.quizTitle || 'Solo Quiz Assignment'}
            </h1>
            {attempt.assignmentTitle && attempt.quizTitle ? (
              <p className="text-xs font-semibold text-[#4b5563]">Quiz: {attempt.quizTitle}</p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {countdown ? (
              <Badge tone={countdown.remainingSecondsCeil <= 5 ? 'coral' : 'yellow'}>
                <Clock className="h-3.5 w-3.5" />
                {countdown.isExpired ? 'Time Up' : formatSeconds(countdown.remainingSecondsCeil)}
              </Badge>
            ) : null}
            {attempt.score ? (
              <Badge tone="success">
                <Award className="h-3.5 w-3.5" />
                {formatScore(attempt.score.totalScore)} pts &middot; Streak{' '}
                {attempt.score.currentStreak}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#ede9fe]">
          <div
            className="h-full rounded-full bg-[#7c3aed] transition-all"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </section>

      {actionError ? (
        <StatusNotice
          tone="warning"
          title="Action Interrupted"
          description={actionError}
          action={
            <Button variant="outline" size="sm" onClick={onRefreshState}>
              <RefreshCw className="h-3.5 w-3.5" />
              Sync State
            </Button>
          }
        />
      ) : null}

      {question ? (
        <Card accent="purple" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#4b5563]">
            <span>
              {question.questionType === 'true_false' ? 'True / False' : 'Multiple Choice'}
            </span>
            <span>{formatScore(question.points)} pts max</span>
          </div>

          <h2 className="text-xl sm:text-2xl font-bold text-[#1e1b4b] leading-snug">
            {question.prompt}
          </h2>

          {question.mediaUrl ? (
            <div className="overflow-hidden rounded-2xl border border-[#e2ddf8] bg-[#faf9ff]">
              <img
                src={question.mediaUrl}
                alt="Question visual"
                className="max-h-64 w-full object-contain"
              />
            </div>
          ) : null}

          <div className="grid gap-3">
            {question.publicOptions.map((option, idx) => {
              const isSelected = isReviewPhase
                ? attempt.review?.submittedAnswer === option.id
                : selectedOptionId === option.id;
              const isCorrectChoice = isReviewPhase && attempt.review?.correctAnswer === option.id;
              const isIncorrectSubmission =
                isReviewPhase && isSelected && attempt.review?.isCorrect === false;

              let styleClass =
                'border-[#e2ddf8] bg-white text-[#1e1b4b] hover:border-[#7c3aed] hover:bg-[#faf9ff]';
              if (isReviewPhase) {
                if (isCorrectChoice) {
                  styleClass = 'border-emerald-500 bg-emerald-50 text-emerald-950';
                } else if (isIncorrectSubmission) {
                  styleClass = 'border-[#e11d48] bg-[#fff1f2] text-[#881337]';
                } else {
                  styleClass = 'border-[#e2ddf8] bg-white text-[#6b7280] opacity-75';
                }
              } else if (isSelected) {
                styleClass =
                  'border-[#7c3aed] bg-[#ede9fe] text-[#4c1d95] ring-2 ring-[#7c3aed]/25';
              }

              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={isReviewPhase || isSubmittingAnswer || isQuestionTimedOut}
                  onClick={() => onSelectOption(option.id)}
                  className={`flex items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3.5 text-left text-base font-semibold transition-all disabled:cursor-default ${styleClass}`}
                >
                  <span className="flex items-center gap-3">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#f3f1ff] text-xs font-extrabold text-[#5b21b6]">
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span>{option.label}</span>
                  </span>
                  {isCorrectChoice ? (
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                  ) : isIncorrectSubmission ? (
                    <XCircle className="h-5 w-5 shrink-0 text-[#e11d48]" />
                  ) : null}
                </button>
              );
            })}
          </div>

          {!isReviewPhase && isQuestionTimedOut ? (
            <div className="rounded-2xl border-2 border-[#fde047] bg-[#fefce8] p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-sm font-bold text-[#713f12]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Time expired for this question. Continue to proceed cleanly.</span>
              </div>
              {isFinalQuestion ? (
                <Button
                  variant="purple"
                  size="lg"
                  disabled={isCompleting}
                  onClick={onCompleteAttempt}
                >
                  {isCompleting ? 'Completing...' : 'Finish Attempt'}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              ) : (
                <Button
                  variant="purple"
                  size="lg"
                  disabled={isAdvancing}
                  onClick={onAdvanceQuestion}
                >
                  {isAdvancing ? 'Loading Next Question...' : 'Skip to Next Question'}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              )}
            </div>
          ) : null}

          {!isReviewPhase && !isQuestionTimedOut ? (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#f3f1ff]">
              <p className="text-xs font-medium text-[#4b5563]">
                Answers are graded server-side upon submission.
              </p>
              <Button
                variant="purple"
                size="lg"
                disabled={!selectedOptionId || isSubmittingAnswer}
                onClick={onSubmitAnswer}
              >
                <Send className="h-4 w-4" />
                {isSubmittingAnswer ? 'Submitting Answer...' : 'Submit Answer'}
              </Button>
            </div>
          ) : null}

          {isReviewPhase && attempt.review ? (
            <div className="space-y-4 pt-3 border-t border-[#f3f1ff]">
              <StatusNotice
                tone={attempt.review.isCorrect ? 'ready' : 'warning'}
                title={
                  attempt.review.isCorrect
                    ? `Correct! +${formatScore(attempt.review.totalPointsAwarded)} pts`
                    : 'Not Quite — Answer Reviewed'
                }
                description={
                  attempt.review.explanation
                    ? attempt.review.explanation
                    : attempt.review.isCorrect
                      ? `Base ${attempt.review.basePoints} + Speed ${attempt.review.speedBonus} + Streak ${attempt.review.streakBonus}`
                      : 'Review the highlighted correct answer before continuing.'
                }
              />

              <div className="flex justify-end">
                {isFinalQuestion ? (
                  <Button
                    variant="purple"
                    size="lg"
                    disabled={isCompleting}
                    onClick={onCompleteAttempt}
                  >
                    {isCompleting ? 'Finalizing Attempt...' : 'Finish Assignment'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button
                    variant="purple"
                    size="lg"
                    disabled={isAdvancing}
                    onClick={onAdvanceQuestion}
                  >
                    {isAdvancing ? 'Loading Next Question...' : 'Next Question'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          ) : null}
        </Card>
      ) : (
        <StatusNotice
          tone="info"
          title="Synchronizing Question State"
          description="No active question payload loaded yet. Click Sync State to restore from Supabase."
          action={
            <Button variant="outline" size="sm" onClick={onRefreshState}>
              Sync State
            </Button>
          }
        />
      )}
    </div>
  );
}
