import type { FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Clock,
  FileText,
  KeyRound,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Input, StatusNotice, getButtonClasses } from '../../components/ui';
import type { OpenQuizAssignmentResult } from '../../services/assignments';
import { formatAssignmentCodeDisplay, normalizeAssignmentCode } from '../../utils/assignmentCode';
import { formatScore, formatShortDateTime } from '../../utils/format';
import { SOLO_AVATAR_OPTIONS, describeAssignmentDiscovery } from './soloStateHelpers';

export interface AssignmentDiscoveryViewProps {
  codeInput: string;
  codeError: string | null;
  nicknameInput: string;
  nicknameError: string | null;
  avatarEmoji: string;
  isOpening: boolean;
  openError: string | null;
  requiredDashboardAction?: string;
  discoveredAssignment: OpenQuizAssignmentResult | null;
  isStarting: boolean;
  startError: string | null;
  onChangeCode: (nextCode: string) => void;
  onSubmitLookup: (event: FormEvent<HTMLFormElement>) => void;
  onChangeNickname: (nextNickname: string) => void;
  onChangeAvatar: (nextAvatar: string) => void;
  onStartOrResume: () => void;
  onResetAssignment: () => void;
}

function formatGradeLabelSafe(gradeLevel: string): string {
  if (gradeLevel === 'elementary') return 'Elementary';
  if (gradeLevel === 'junior_high') return 'Junior High';
  if (gradeLevel === 'senior_high') return 'Senior High';
  return gradeLevel;
}

export function AssignmentDiscoveryView({
  codeInput,
  codeError,
  nicknameInput,
  nicknameError,
  avatarEmoji,
  isOpening,
  openError,
  requiredDashboardAction,
  discoveredAssignment,
  isStarting,
  startError,
  onChangeCode,
  onSubmitLookup,
  onChangeNickname,
  onChangeAvatar,
  onStartOrResume,
  onResetAssignment,
}: AssignmentDiscoveryViewProps) {
  const availability = discoveredAssignment
    ? describeAssignmentDiscovery(discoveredAssignment)
    : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Badge tone="purple">
            <KeyRound className="h-3.5 w-3.5" />
            Self-Paced Solo Assignment
          </Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Open Quiz Assignment</h1>
          <p className="text-sm text-[#4b5563]">
            Enter the 8-character assignment code from your teacher to begin or resume
            independently.
          </p>
        </div>

        <Link to="/" className={getButtonClasses('outline', 'sm')}>
          <ArrowLeft className="h-4 w-4" />
          Back Home
        </Link>
      </div>

      <Card accent="purple" className="space-y-4">
        <form onSubmit={onSubmitLookup} className="space-y-4" noValidate>
          <Input
            id="assignment-code-input"
            label="8-Character Assignment Code"
            name="assignmentCode"
            placeholder="e.g. ABCD2345"
            value={codeInput}
            onChange={(e) => onChangeCode(normalizeAssignmentCode(e.target.value))}
            hint={
              codeInput
                ? `Formatted: ${formatAssignmentCodeDisplay(codeInput)}`
                : '8 characters (no wait room or extra players required)'
            }
            error={codeError ?? undefined}
            maxLength={9}
            autoComplete="off"
          />

          <div className="flex flex-wrap gap-2.5">
            <Button type="submit" variant="purple" size="lg" disabled={isOpening || isStarting}>
              {isOpening ? 'Looking Up Assignment...' : 'Find Assignment'}
              <ArrowRight className="h-4 w-4" />
            </Button>
            {discoveredAssignment ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={isStarting}
                onClick={onResetAssignment}
              >
                <RotateCcw className="h-4 w-4" />
                Change Code
              </Button>
            ) : null}
          </div>
        </form>
      </Card>

      {openError ? (
        <StatusNotice
          tone="warning"
          title="Unable to Open Assignment"
          description={
            requiredDashboardAction ? `${openError} ${requiredDashboardAction}` : openError
          }
        />
      ) : null}

      {discoveredAssignment && availability ? (
        <Card accent="blue" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  availability.availability === 'resumable' ||
                  availability.availability === 'ready_to_start'
                    ? 'success'
                    : 'yellow'
                }
              >
                {availability.headline}
              </Badge>
              <Badge tone="neutral">{discoveredAssignment.assignmentCode}</Badge>
            </div>
            <Badge tone="purple">Status: {discoveredAssignment.status}</Badge>
          </div>

          <div className="space-y-1.5">
            <h2 className="text-2xl font-bold text-[#1e1b4b]">{discoveredAssignment.title}</h2>
            <p className="text-sm font-semibold text-[#4b5563]">
              Quiz: {discoveredAssignment.quizTitle}
            </p>
            <p className="text-xs text-[#4b5563]">{availability.description}</p>
          </div>

          <div className="grid gap-3 rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] p-4 text-xs font-semibold text-[#4b5563] sm:grid-cols-2">
            <span className="inline-flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5 text-[#7c3aed]" />
              {discoveredAssignment.subject} &middot;{' '}
              {formatGradeLabelSafe(discoveredAssignment.gradeLevel)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-[#2563eb]" />
              {discoveredAssignment.questionCount}{' '}
              {discoveredAssignment.questionCount === 1 ? 'question' : 'questions'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-[#ff6b6b]" />
              Due:{' '}
              {discoveredAssignment.dueAt
                ? formatShortDateTime(discoveredAssignment.dueAt)
                : 'No deadline'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-[#7c3aed]" />
              {discoveredAssignment.settings.enforceQuestionTimer
                ? 'Timed per question'
                : 'Self-paced (no timer)'}
            </span>
            {discoveredAssignment.attemptsRemaining !== null ? (
              <span>
                Attempts remaining: <strong>{discoveredAssignment.attemptsRemaining}</strong> (used{' '}
                {discoveredAssignment.attemptsUsed}
                {discoveredAssignment.maxAttempts !== null
                  ? ` / ${discoveredAssignment.maxAttempts}`
                  : ''}
                )
              </span>
            ) : (
              <span>Unlimited attempts allowed (used {discoveredAssignment.attemptsUsed})</span>
            )}
          </div>

          {discoveredAssignment.latestCompletedAttempt ? (
            <StatusNotice
              tone="info"
              title={`Previous Completed Attempt #${discoveredAssignment.latestCompletedAttempt.attemptNumber}`}
              description={`Latest score: ${formatScore(discoveredAssignment.latestCompletedAttempt.totalScore)} pts (${discoveredAssignment.latestCompletedAttempt.correctCount}/${discoveredAssignment.latestCompletedAttempt.answeredCount} correct answered).`}
            />
          ) : null}

          {availability.actionKind ? (
            <div className="space-y-4 pt-2 border-t border-[#f3f1ff]">
              {availability.actionKind === 'start' ? (
                <div className="space-y-4">
                  <Input
                    id="solo-nickname"
                    label="Display Nickname"
                    name="nickname"
                    placeholder="e.g. Student"
                    value={nicknameInput}
                    maxLength={20}
                    error={nicknameError ?? undefined}
                    onChange={(e) => onChangeNickname(e.target.value)}
                    hint="2-20 characters (defaults to Student if left blank)"
                  />

                  <div className="space-y-1.5">
                    <span className="block text-sm font-bold text-[#1e1b4b]">Avatar</span>
                    <div className="flex flex-wrap gap-2">
                      {SOLO_AVATAR_OPTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => onChangeAvatar(emoji)}
                          className={`flex h-10 w-10 items-center justify-center rounded-xl border-2 text-lg transition-transform ${
                            avatarEmoji === emoji
                              ? 'border-[#7c3aed] bg-[#ede9fe] scale-105'
                              : 'border-[#e2ddf8] bg-white hover:bg-[#faf9ff]'
                          }`}
                          aria-label={`Select avatar ${emoji}`}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              {startError ? (
                <StatusNotice
                  tone="warning"
                  title="Unable to Launch Attempt"
                  description={startError}
                />
              ) : null}

              <Button
                variant={availability.actionKind === 'resume' ? 'yellow' : 'purple'}
                size="lg"
                className="w-full"
                disabled={isStarting}
                onClick={onStartOrResume}
              >
                <Play className="h-4 w-4" />
                {isStarting
                  ? availability.actionKind === 'resume'
                    ? 'Resuming Attempt...'
                    : 'Starting Attempt...'
                  : availability.actionLabel}
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card accent="none" className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#7c3aed]" aria-hidden="true" />
        <div className="space-y-1 text-xs text-[#4b5563]">
          <p className="font-bold text-[#1e1b4b]">Solo Self-Paced Mode</p>
          <p>
            You can start immediately by yourself and resume across browser refreshes if an
            in-progress attempt is still open. Looking for a live 6-character classroom lobby?{' '}
            <Link to="/join" className="font-bold text-[#2563eb] underline">
              Go to Live Room Join
            </Link>
            .
          </p>
        </div>
      </Card>
    </div>
  );
}
