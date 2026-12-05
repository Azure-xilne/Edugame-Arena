import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { Button, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import {
  SoloPlayView,
  SoloResultsView,
  applyAdvancedQuestionToViewState,
  applyCompletedAttemptToViewState,
  applySubmittedAnswerToViewState,
  isQuestionTimerEnabled,
  mapAttemptStateRpcToViewState,
  type ActiveSoloAttemptViewState,
} from '../../features/solo';
import { AssignmentServiceError, assignmentService } from '../../services/assignments';

export function SoloAttemptPlayPage() {
  const { attemptId } = useParams<{ attemptId: string }>();

  const [attempt, setAttempt] = useState<ActiveSoloAttemptViewState | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(attemptId));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [requiredDashboardAction, setRequiredDashboardAction] = useState<string | undefined>();

  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [timerDeadlineHit, setTimerDeadlineHit] = useState(false);

  const [isSubmittingAnswer, setIsSubmittingAnswer] = useState(false);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const syncFromServer = useCallback(async (targetAttemptId: string) => {
    setIsLoading(true);
    setLoadError(null);
    setRequiredDashboardAction(undefined);
    setActionError(null);

    try {
      const serverState = await assignmentService.getSoloAttemptState(targetAttemptId);
      const mapped = mapAttemptStateRpcToViewState(serverState);
      setAttempt(mapped);
      setSelectedOptionId(null);
      setTimerDeadlineHit(false);
      setNowMs(Date.now());
    } catch (error) {
      if (error instanceof AssignmentServiceError) {
        setLoadError(error.message);
        setRequiredDashboardAction(error.requiredDashboardAction);
      } else {
        setLoadError(error instanceof Error ? error.message : 'Unable to load solo attempt.');
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!attemptId) return;

    let active = true;
    assignmentService
      .getSoloAttemptState(attemptId)
      .then((serverState) => {
        if (!active) return;
        setAttempt(mapAttemptStateRpcToViewState(serverState));
        setSelectedOptionId(null);
        setTimerDeadlineHit(false);
        setNowMs(Date.now());
        setLoadError(null);
        setRequiredDashboardAction(undefined);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof AssignmentServiceError) {
          setLoadError(error.message);
          setRequiredDashboardAction(error.requiredDashboardAction);
        } else {
          setLoadError(error instanceof Error ? error.message : 'Unable to load solo attempt.');
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [attemptId]);

  const timerActive = Boolean(
    attempt &&
    !attempt.completion &&
    attempt.phase === 'question_active' &&
    isQuestionTimerEnabled(
      { enforceQuestionTimer: attempt.enforceQuestionTimer },
      attempt.question,
    ),
  );

  useEffect(() => {
    if (!timerActive) return;

    const timerHandle = setInterval(() => {
      setNowMs(Date.now());
    }, 250);

    return () => {
      clearInterval(timerHandle);
    };
  }, [timerActive]);

  const handleSubmitAnswer = async () => {
    if (
      !attempt?.question ||
      !selectedOptionId ||
      isSubmittingAnswer ||
      isAdvancing ||
      isCompleting
    ) {
      return;
    }

    setActionError(null);
    setIsSubmittingAnswer(true);

    try {
      const response = await assignmentService.submitSoloAnswer({
        attemptId: attempt.attemptId,
        sessionQuestionId: attempt.question.sessionQuestionId,
        submittedAnswer: selectedOptionId,
      });

      setAttempt((prev) => (prev ? applySubmittedAnswerToViewState(prev, response) : prev));
    } catch (error) {
      if (error instanceof AssignmentServiceError && error.code === 'deadline_expired') {
        setTimerDeadlineHit(true);
        setActionError('Time expired on the server for this question. Continue to the next step.');
      } else if (
        error instanceof AssignmentServiceError &&
        (error.code === 'round_closed' || error.code === 'attempt_completed')
      ) {
        await syncFromServer(attempt.attemptId);
      } else {
        setActionError(
          error instanceof Error
            ? error.message
            : 'Unable to submit answer. Progress has not advanced; you can retry.',
        );
      }
    } finally {
      setIsSubmittingAnswer(false);
    }
  };

  const handleAdvanceQuestion = async () => {
    if (!attempt || isAdvancing || isSubmittingAnswer || isCompleting) {
      return;
    }

    setActionError(null);
    setIsAdvancing(true);

    try {
      const response = await assignmentService.advanceSoloQuestion({
        attemptId: attempt.attemptId,
        expectedIndex: attempt.currentQuestionIndex,
      });

      setAttempt((prev) => (prev ? applyAdvancedQuestionToViewState(prev, response) : prev));
      setSelectedOptionId(null);
      setTimerDeadlineHit(false);
      setNowMs(Date.now());
    } catch (error) {
      if (error instanceof AssignmentServiceError && error.code === 'stale_question_index') {
        await syncFromServer(attempt.attemptId);
      } else {
        setActionError(
          error instanceof Error
            ? error.message
            : 'Unable to load the next question. Check connection and retry.',
        );
      }
    } finally {
      setIsAdvancing(false);
    }
  };

  const handleCompleteAttempt = async () => {
    if (!attempt || isCompleting || isSubmittingAnswer || isAdvancing) {
      return;
    }

    setActionError(null);
    setIsCompleting(true);

    try {
      const response = await assignmentService.completeSoloAttempt({
        attemptId: attempt.attemptId,
      });

      setAttempt((prev) => (prev ? applyCompletedAttemptToViewState(prev, response) : prev));
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Unable to finalize solo attempt right now. Please retry.',
      );
    } finally {
      setIsCompleting(false);
    }
  };

  if (!attemptId) {
    return (
      <Card accent="coral" className="mx-auto max-w-xl space-y-4">
        <h1 className="text-2xl font-bold text-[#1e1b4b]">Missing Solo Attempt ID</h1>
        <p className="text-sm text-[#4b5563]">
          Enter your 8-character assignment code to open or resume a solo attempt.
        </p>
        <Link to="/solo" className={getButtonClasses('purple', 'md')}>
          Open Assignment Code Entry
        </Link>
      </Card>
    );
  }

  if (isLoading && !attempt) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <StatusNotice
          tone="info"
          title="Loading Solo Quiz Attempt"
          description="Restoring authoritative question progress from Supabase..."
        />
      </div>
    );
  }

  if (loadError && !attempt) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <StatusNotice
          tone="warning"
          title="Unable to Load Solo Attempt"
          description={
            requiredDashboardAction ? `${loadError} ${requiredDashboardAction}` : loadError
          }
          action={
            <Button variant="outline" size="sm" onClick={() => syncFromServer(attemptId)}>
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Recovery
            </Button>
          }
        />
        <Link to="/solo" className={getButtonClasses('outline', 'md')}>
          <ArrowLeft className="h-4 w-4" />
          Back to Assignment Code Entry
        </Link>
      </div>
    );
  }

  if (!attempt) {
    return (
      <Card accent="coral" className="mx-auto max-w-xl space-y-4">
        <h1 className="text-2xl font-bold text-[#1e1b4b]">Solo Attempt Unavailable</h1>
        <p className="text-sm text-[#4b5563]">
          This attempt could not be restored. Re-open the assignment using your 8-character code.
        </p>
        <Link to="/solo" className={getButtonClasses('purple', 'md')}>
          Open Assignment
        </Link>
      </Card>
    );
  }

  if (attempt.completion) {
    return <SoloResultsView completion={attempt.completion} />;
  }

  return (
    <SoloPlayView
      attempt={attempt}
      selectedOptionId={selectedOptionId}
      nowMs={nowMs}
      timerDeadlineHit={timerDeadlineHit}
      isSubmittingAnswer={isSubmittingAnswer}
      isAdvancing={isAdvancing}
      isCompleting={isCompleting}
      actionError={actionError}
      onSelectOption={setSelectedOptionId}
      onSubmitAnswer={handleSubmitAnswer}
      onAdvanceQuestion={handleAdvanceQuestion}
      onCompleteAttempt={handleCompleteAttempt}
      onRefreshState={() => syncFromServer(attempt.attemptId)}
    />
  );
}
