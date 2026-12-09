import { useEffect } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Flame,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, StatusNotice } from '../../../components/ui';
import { formatScore, formatSeconds } from '../../../utils/format';
import { computeServerQuestionCountdown, isQuestionTimerEnabled } from '../soloStateHelpers';
import { resolveTrueFalseOptions } from './trueFalseHelpers';
import type { SoloGameAdapterProps } from './types';

export function TrueFalseSoloAdapter({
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
}: SoloGameAdapterProps) {
  const question = attempt.question;
  const isReviewPhase = attempt.phase === 'question_review' && attempt.review !== null;
  const isFinalStatement = attempt.currentQuestionIndex + 1 >= attempt.totalQuestions;
  const timerEnabled = isQuestionTimerEnabled(
    { enforceQuestionTimer: attempt.enforceQuestionTimer },
    question,
  );
  const countdown = timerEnabled ? computeServerQuestionCountdown(question?.closesAt, nowMs) : null;
  const isStatementTimedOut = Boolean(!isReviewPhase && (timerDeadlineHit || countdown?.isExpired));

  const { trueOption, falseOption } = resolveTrueFalseOptions(question?.publicOptions ?? []);
  const hasBinaryOptions = Boolean(trueOption && falseOption);

  const progressPercent =
    attempt.totalQuestions > 0
      ? Math.min(
          100,
          Math.round(((attempt.currentQuestionIndex + 1) / attempt.totalQuestions) * 100),
        )
      : 0;

  useEffect(() => {
    if (typeof window === 'undefined' || !question || !hasBinaryOptions) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if (isSubmittingAnswer || isAdvancing || isCompleting) {
        return;
      }

      const key = event.key.toLowerCase();
      if (!isReviewPhase && !isStatementTimedOut) {
        if ((key === 't' || key === '1') && trueOption) {
          event.preventDefault();
          onSelectOption(trueOption.id);
        } else if ((key === 'f' || key === '2') && falseOption) {
          event.preventDefault();
          onSelectOption(falseOption.id);
        } else if (key === 'enter' && selectedOptionId) {
          event.preventDefault();
          onSubmitAnswer();
        }
      } else if (key === 'enter') {
        event.preventDefault();
        if (isFinalStatement) {
          onCompleteAttempt();
        } else {
          onAdvanceQuestion();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    falseOption,
    hasBinaryOptions,
    isAdvancing,
    isCompleting,
    isFinalStatement,
    isReviewPhase,
    isStatementTimedOut,
    isSubmittingAnswer,
    onAdvanceQuestion,
    onCompleteAttempt,
    onSelectOption,
    onSubmitAnswer,
    question,
    selectedOptionId,
    trueOption,
  ]);

  const choices = [
    {
      kind: 'true' as const,
      option: trueOption,
      defaultLabel: 'True',
      shortcut: 'T',
      Icon: CheckCircle2,
      activeStyle: 'border-emerald-600 bg-emerald-50 text-emerald-950 ring-4 ring-emerald-500/20',
      idleStyle:
        'border-[#bfdbfe] bg-[#eff6ff] text-[#1e3a8a] hover:border-emerald-500 hover:bg-emerald-50/70',
      iconColor: 'text-emerald-600',
    },
    {
      kind: 'false' as const,
      option: falseOption,
      defaultLabel: 'False',
      shortcut: 'F',
      Icon: XCircle,
      activeStyle: 'border-[#e11d48] bg-[#fff1f2] text-[#881337] ring-4 ring-[#ff6b6b]/25',
      idleStyle:
        'border-[#fecdd3] bg-[#fff5f5] text-[#881337] hover:border-[#e11d48] hover:bg-[#ffe4e6]/70',
      iconColor: 'text-[#e11d48]',
    },
  ];

  const authoritativeCorrectLabel = isReviewPhase
    ? trueOption && attempt.review?.correctAnswer === trueOption.id
      ? trueOption.label
      : falseOption && attempt.review?.correctAnswer === falseOption.id
        ? falseOption.label
        : 'Verified'
    : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-3xl border-2 border-[#bfdbfe] bg-white p-5 sm:p-6 shadow-[0_10px_28px_-10px_rgba(37,99,235,0.16)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="blue">True or False</Badge>
              <Badge tone="purple">
                Statement {attempt.currentQuestionIndex + 1} of {attempt.totalQuestions}
              </Badge>
              <Badge tone="neutral">Attempt #{attempt.attemptNumber}</Badge>
              {attempt.resumed ? <Badge tone="blue">Resumed</Badge> : null}
            </div>
            <h1 className="text-2xl font-bold text-[#1e1b4b]">
              {attempt.assignmentTitle || attempt.quizTitle || 'True or False Challenge'}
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
                {formatScore(attempt.score.totalScore)} pts
              </Badge>
            ) : null}
            {attempt.score && attempt.score.currentStreak > 0 ? (
              <Badge tone="coral">
                <Flame className="h-3.5 w-3.5" />
                Streak {attempt.score.currentStreak}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#dbeafe]">
          <div
            className="h-full rounded-full bg-[#2563eb] transition-all"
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
        <Card accent="blue" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#4b5563]">
            <span className="inline-flex items-center gap-1.5 text-[#1d4ed8]">
              <ShieldCheck className="h-4 w-4" />
              Fact Check Statement
            </span>
            <span>{formatScore(question.points)} pts max</span>
          </div>

          <div className="rounded-2xl border-2 border-[#e2ddf8] bg-[#faf9ff] p-6 text-center space-y-4">
            <h2 className="text-xl sm:text-3xl font-bold text-[#1e1b4b] leading-snug">
              {question.prompt}
            </h2>

            {question.mediaUrl ? (
              <div className="overflow-hidden rounded-2xl border border-[#e2ddf8] bg-white">
                <img
                  src={question.mediaUrl}
                  alt="Statement visual"
                  className="mx-auto max-h-64 w-full object-contain"
                />
              </div>
            ) : null}
          </div>

          {hasBinaryOptions ? (
            <div
              className="grid grid-cols-1 sm:grid-cols-2 gap-4"
              role="group"
              aria-label="True or False choices"
            >
              {choices.map(
                ({
                  kind,
                  option,
                  defaultLabel,
                  shortcut,
                  Icon,
                  activeStyle,
                  idleStyle,
                  iconColor,
                }) => {
                  if (!option) return null;

                  const isSelected = isReviewPhase
                    ? attempt.review?.submittedAnswer === option.id
                    : selectedOptionId === option.id;
                  const isCorrectChoice =
                    isReviewPhase && attempt.review?.correctAnswer === option.id;
                  const isIncorrectSubmission =
                    isReviewPhase && isSelected && attempt.review?.isCorrect === false;

                  let cardStyle = idleStyle;
                  if (isReviewPhase) {
                    if (isCorrectChoice) {
                      cardStyle =
                        'border-emerald-500 bg-emerald-50 text-emerald-950 ring-2 ring-emerald-500/20';
                    } else if (isIncorrectSubmission) {
                      cardStyle =
                        'border-[#e11d48] bg-[#fff1f2] text-[#881337] ring-2 ring-[#e11d48]/20';
                    } else {
                      cardStyle = 'border-[#e2ddf8] bg-white text-[#6b7280] opacity-70';
                    }
                  } else if (isSelected) {
                    cardStyle = activeStyle;
                  }

                  return (
                    <button
                      key={option.id}
                      type="button"
                      data-choice-kind={kind}
                      aria-pressed={isSelected}
                      disabled={isReviewPhase || isSubmittingAnswer || isStatementTimedOut}
                      onClick={() => onSelectOption(option.id)}
                      className={`flex min-h-[96px] flex-col items-center justify-center gap-2 rounded-2xl border-2 px-5 py-4 text-center transition-all cursor-pointer disabled:cursor-default ${cardStyle}`}
                    >
                      <div className="flex items-center gap-2.5">
                        <Icon className={`h-6 w-6 shrink-0 ${iconColor}`} />
                        <span className="font-display text-xl sm:text-2xl font-extrabold">
                          {option.label || defaultLabel}
                        </span>
                      </div>
                      <span className="rounded-lg bg-white/80 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#4b5563]">
                        Shortcut: {shortcut}
                      </span>
                    </button>
                  );
                },
              )}
            </div>
          ) : (
            <StatusNotice
              tone="warning"
              title="Invalid Statement Options"
              description="This True or False statement is missing two server options. Click Sync State or contact your teacher."
              action={
                <Button variant="outline" size="sm" onClick={onRefreshState}>
                  Sync State
                </Button>
              }
            />
          )}

          {!isReviewPhase && isStatementTimedOut ? (
            <div className="rounded-2xl border-2 border-[#fde047] bg-[#fefce8] p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-sm font-bold text-[#713f12]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Time expired for this statement. Continue to proceed cleanly.</span>
              </div>
              {isFinalStatement ? (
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
                  {isAdvancing ? 'Loading Next Statement...' : 'Skip to Next Statement'}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              )}
            </div>
          ) : null}

          {!isReviewPhase && !isStatementTimedOut && hasBinaryOptions ? (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#f3f1ff]">
              <p className="text-xs font-medium text-[#4b5563]">
                Server-graded upon submission &middot; Press T (True) or F (False)
              </p>
              <Button
                variant="purple"
                size="lg"
                disabled={!selectedOptionId || isSubmittingAnswer}
                onClick={onSubmitAnswer}
              >
                <Send className="h-4 w-4" />
                {isSubmittingAnswer ? 'Submitting Answer...' : 'Submit Statement'}
              </Button>
            </div>
          ) : null}

          {isReviewPhase && attempt.review ? (
            <div className="space-y-4 pt-3 border-t border-[#f3f1ff]">
              <StatusNotice
                tone={attempt.review.isCorrect ? 'ready' : 'warning'}
                title={
                  attempt.review.isCorrect
                    ? `Correct (${authoritativeCorrectLabel})! +${formatScore(attempt.review.totalPointsAwarded)} pts`
                    : `Fact Check: Answer is ${authoritativeCorrectLabel}`
                }
                description={
                  attempt.review.explanation
                    ? attempt.review.explanation
                    : attempt.review.isCorrect
                      ? `Base ${attempt.review.basePoints} + Speed ${attempt.review.speedBonus} + Streak ${attempt.review.streakBonus}`
                      : 'Review the highlighted statement answer before continuing.'
                }
              />

              <div className="flex justify-end">
                {isFinalStatement ? (
                  <Button
                    variant="purple"
                    size="lg"
                    disabled={isCompleting}
                    onClick={onCompleteAttempt}
                  >
                    {isCompleting ? 'Finalizing Attempt...' : 'Finish True or False'}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button
                    variant="purple"
                    size="lg"
                    disabled={isAdvancing}
                    onClick={onAdvanceQuestion}
                  >
                    {isAdvancing ? 'Loading Next Statement...' : 'Next Statement'}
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
          title="Synchronizing Statement State"
          description="No active statement payload loaded yet. Click Sync State to restore from Supabase."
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
