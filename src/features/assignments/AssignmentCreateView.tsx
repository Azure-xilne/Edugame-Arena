import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCopy,
  CloudOff,
  FileCheck2,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Input, StatusNotice, getButtonClasses } from '../../components/ui';
import { getGameById, getGameCapability } from '../../games';
import type { CreateQuizAssignmentResult } from '../../services/assignments';
import type { TeacherQuizLibraryState } from '../../services/quizzes';
import { formatAssignmentCodeDisplay } from '../../utils/assignmentCode';
import { formatShortDateTime } from '../../utils/format';
import type { Quiz } from '../quizzes/types';
import { AssignmentStatusBadge } from './AssignmentStatusBadge';
import {
  evaluateQuizAssignmentEligibility,
  type AssignmentFormState,
} from './assignmentValidation';

export interface AssignmentCreateViewProps {
  isLoading: boolean;
  libraryState: TeacherQuizLibraryState | null;
  form: AssignmentFormState;
  preselectedIneligibleReason?: string | null;
  fieldErrors: Record<string, string>;
  summaryErrors: string[];
  submitError: string | null;
  isSubmitting: boolean;
  createdAssignment: CreateQuizAssignmentResult | null;
  copiedCode: boolean;
  copyMessage: string | null;
  isImportingQuarantined?: boolean;
  quarantineActionMessage?: string | null;
  onConfirmImportQuarantined?: (draftIds: string[]) => void | Promise<void>;
  onRetrySync: () => void;
  onChangeForm: (updater: (prev: AssignmentFormState) => AssignmentFormState) => void;
  onSubmit: () => void;
  onCopyCode: (code: string) => void;
  onCreateAnother: () => void;
}

export function AssignmentCreateView({
  isLoading,
  libraryState,
  form,
  preselectedIneligibleReason,
  fieldErrors,
  summaryErrors,
  submitError,
  isSubmitting,
  createdAssignment,
  copiedCode,
  copyMessage,
  isImportingQuarantined = false,
  quarantineActionMessage,
  onConfirmImportQuarantined,
  onRetrySync,
  onChangeForm,
  onSubmit,
  onCopyCode,
  onCreateAnother,
}: AssignmentCreateViewProps) {
  const [selectedQuarantineIds, setSelectedQuarantineIds] = useState<string[]>([]);
  const [confirmQuarantineOwnership, setConfirmQuarantineOwnership] = useState(false);

  const allQuizzes = libraryState?.quizzes ?? [];
  const quarantinedDrafts = libraryState?.quarantinedDrafts ?? [];
  const classifiedQuizzes = allQuizzes.map((quiz) => ({
    quiz,
    eligibility: evaluateQuizAssignmentEligibility(quiz),
  }));
  const eligibleQuizzes: Quiz[] = classifiedQuizzes
    .filter((entry) => entry.eligibility.eligible)
    .map((entry) => entry.quiz);
  const ineligibleQuizzes = classifiedQuizzes.filter((entry) => !entry.eligibility.eligible);
  const selectedQuiz = eligibleQuizzes.find((quiz) => quiz.id === form.quizId) ?? null;
  const selectedQuizSupportsShuffleOptions = selectedQuiz
    ? getGameCapability(selectedQuiz.gameMode).supportsShuffleOptions
    : true;

  const isCloudBlocked = libraryState !== null && !libraryState.isCloudActive;

  if (createdAssignment) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Badge tone="success">Assignment Created</Badge>
            <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">{createdAssignment.title}</h1>
            <p className="text-sm text-[#4b5563]">
              Your cloud assignment is active. Share the 8-character code below with students once
              student gameplay unlocks.
            </p>
          </div>
          <Link to="/teacher/assignments" className={getButtonClasses('outline', 'md')}>
            <ArrowLeft className="h-4 w-4" />
            All Assignments
          </Link>
        </div>

        <StatusNotice
          tone="ready"
          title="Assignment Published in Supabase"
          description={`Created at ${formatShortDateTime(createdAssignment.createdAt)} (${createdAssignment.questionCount} question${createdAssignment.questionCount === 1 ? '' : 's'}).`}
        />

        <Card accent="purple" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#5b21b6]">
                Generated Assignment Code
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <p
                  className="rounded-2xl border-2 border-[#ddd6fe] bg-[#faf9ff] px-5 py-3 font-mono text-2xl sm:text-3xl font-extrabold tracking-widest text-[#1e1b4b]"
                  data-testid="generated-assignment-code"
                >
                  {createdAssignment.assignmentCode}
                </p>
                <span className="text-xs font-semibold text-[#4b5563]">
                  Display: {formatAssignmentCodeDisplay(createdAssignment.assignmentCode)}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <AssignmentStatusBadge status={createdAssignment.status} />
              <Button
                variant="yellow"
                size="md"
                onClick={() => onCopyCode(createdAssignment.assignmentCode)}
              >
                {copiedCode ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />}
                {copiedCode ? 'Copied Code' : 'Copy Code'}
              </Button>
            </div>
          </div>

          {copyMessage ? (
            <p className="text-xs font-bold text-emerald-700" role="status">
              {copyMessage}
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-3 pt-2 border-t border-[#f3f1ff] text-xs font-semibold text-[#4b5563]">
            <div>
              <span className="block text-[11px] uppercase tracking-wider">Available From</span>
              <span className="text-[#1e1b4b]">
                {formatShortDateTime(createdAssignment.availableFrom)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] uppercase tracking-wider">Due Date</span>
              <span className="text-[#1e1b4b]">
                {createdAssignment.dueAt
                  ? formatShortDateTime(createdAssignment.dueAt)
                  : 'No deadline'}
              </span>
            </div>
            <div>
              <span className="block text-[11px] uppercase tracking-wider">Max Attempts</span>
              <span className="text-[#1e1b4b]">
                {createdAssignment.maxAttempts === null
                  ? 'Unlimited'
                  : `${createdAssignment.maxAttempts} attempt(s)`}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              to={`/teacher/assignments/${encodeURIComponent(createdAssignment.assignmentId)}`}
              className={getButtonClasses('purple', 'md')}
            >
              View Assignment Details
            </Link>
            <Button variant="outline" size="md" onClick={onCreateAnother}>
              Create Another Assignment
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="purple">Teacher Assignments</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Create Cloud Assignment</h1>
          <p className="text-sm text-[#4b5563]">
            Turn a Ready Quick Quiz or True or False quiz from your Supabase cloud library into an
            8-character solo assignment code.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link to="/teacher/assignments" className={getButtonClasses('outline', 'md')}>
            <ArrowLeft className="h-4 w-4" />
            All Assignments
          </Link>
          <Link to="/teacher/quizzes" className={getButtonClasses('ghost', 'md')}>
            Quiz Library
          </Link>
        </div>
      </div>

      {isLoading ? (
        <StatusNotice
          tone="info"
          title="Loading Cloud Quizzes"
          description="Bootstrapping teacher session and inspecting eligible cloud quizzes..."
        />
      ) : null}

      {isCloudBlocked && libraryState ? (
        <StatusNotice
          tone="warning"
          title={libraryState.statusTitle}
          description={
            libraryState.requiredDashboardAction
              ? `${libraryState.statusMessage} ${libraryState.requiredDashboardAction} Local-only quizzes cannot be assigned.`
              : `${libraryState.statusMessage} Local-only quizzes cannot be assigned.`
          }
          action={
            <Button variant="outline" size="sm" onClick={onRetrySync}>
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Cloud Sync
            </Button>
          }
        />
      ) : null}

      {preselectedIneligibleReason ? (
        <StatusNotice
          tone="warning"
          title="Selected Quiz Cannot Be Assigned"
          description={preselectedIneligibleReason}
        />
      ) : null}

      {submitError ? (
        <StatusNotice
          tone="warning"
          title="Unable to Create Assignment"
          description={submitError}
        />
      ) : null}

      {summaryErrors.length > 0 ? (
        <div
          className="rounded-3xl border-2 border-[#e11d48] bg-[#fff1f2] p-4 text-sm text-[#be123c]"
          role="alert"
        >
          <p className="font-bold">Please fix these assignment fields:</p>
          <ul className="mt-1.5 list-disc pl-5 space-y-0.5 text-xs font-semibold">
            {summaryErrors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {!isLoading && !isCloudBlocked && eligibleQuizzes.length === 0 ? (
        <Card accent="yellow" className="space-y-4">
          <div className="flex items-start gap-3">
            <CloudOff className="mt-0.5 h-6 w-6 text-[#854d0e]" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-xl font-bold text-[#1e1b4b]">No Eligible Cloud Quizzes Found</h2>
              <p className="text-sm text-[#4b5563]">
                Assignments require a quiz synced to Supabase with status <strong>Ready</strong>,
                game mode <strong>Quick Quiz</strong> or <strong>True or False</strong>, and valid
                questions. Local-only or Draft quizzes cannot be assigned.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/teacher/quizzes" className={getButtonClasses('purple', 'md')}>
              Open Quiz Library
            </Link>
            <Link to="/teacher/create" className={getButtonClasses('outline', 'md')}>
              Create Ready Quiz
            </Link>
          </div>
        </Card>
      ) : null}

      <Card accent="purple" className="space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="assignment-quiz-id" className="text-sm font-bold text-[#1e1b4b]">
              1. Select Eligible Cloud Quiz *
            </label>
            <Badge tone="blue">
              <FileCheck2 className="h-3.5 w-3.5" />
              {eligibleQuizzes.length} eligible
            </Badge>
          </div>

          <select
            id="assignment-quiz-id"
            value={form.quizId}
            disabled={isCloudBlocked || eligibleQuizzes.length === 0 || isSubmitting}
            onChange={(e) => {
              const nextId = e.target.value;
              onChangeForm((prev) => ({ ...prev, quizId: nextId }));
            }}
            className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20 disabled:bg-[#f3f1ff] disabled:text-[#6b7280]"
          >
            <option value="">
              {eligibleQuizzes.length === 0
                ? 'No eligible cloud Ready Quick Quiz or True or False quizzes available'
                : 'Choose a cloud quiz...'}
            </option>
            {eligibleQuizzes.map((quiz) => (
              <option key={quiz.id} value={quiz.id}>
                {quiz.title} ({getGameById(quiz.gameMode)?.name ?? quiz.gameMode} · {quiz.subject} ·{' '}
                {quiz.questions.length} Qs)
              </option>
            ))}
          </select>

          {fieldErrors.quizId ? (
            <p className="text-xs font-semibold text-[#e11d48]" role="alert">
              {fieldErrors.quizId}
            </p>
          ) : null}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Input
            id="assignment-title"
            label="Assignment Title (optional)"
            placeholder={
              selectedQuiz
                ? `Defaults to "${selectedQuiz.title}"`
                : 'Leave blank to use selected quiz title'
            }
            value={form.title}
            maxLength={120}
            error={fieldErrors.title}
            disabled={isSubmitting}
            onChange={(e) => {
              const value = e.target.value;
              onChangeForm((prev) => ({ ...prev, title: value }));
            }}
          />

          <div className="space-y-1.5">
            <label
              htmlFor="assignment-max-attempts"
              className="block text-sm font-bold text-[#1e1b4b]"
            >
              Maximum Attempts (1–50 or Unlimited)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                id="assignment-max-attempts"
                type="number"
                min={1}
                max={50}
                disabled={form.unlimitedAttempts || isSubmitting}
                value={form.maxAttemptsInput}
                onChange={(e) => {
                  const value = e.target.value;
                  onChangeForm((prev) => ({ ...prev, maxAttemptsInput: value }));
                }}
                className="w-28 rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-bold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20 disabled:bg-[#f3f1ff] disabled:text-[#6b7280]"
              />
              <label className="inline-flex items-center gap-2 text-sm font-semibold text-[#4b5563] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.unlimitedAttempts}
                  disabled={isSubmitting}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    onChangeForm((prev) => ({ ...prev, unlimitedAttempts: checked }));
                  }}
                  className="h-4 w-4 rounded accent-[#7c3aed]"
                />
                Unlimited attempts
              </label>
            </div>
            {fieldErrors.maxAttempts ? (
              <p className="text-xs font-semibold text-[#e11d48]" role="alert">
                {fieldErrors.maxAttempts}
              </p>
            ) : null}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="assignment-available-from"
              className="inline-flex items-center gap-1.5 text-sm font-bold text-[#1e1b4b]"
            >
              <Calendar className="h-4 w-4 text-[#7c3aed]" />
              Available From <span className="font-normal text-[#4b5563]">(optional)</span>
            </label>
            <input
              id="assignment-available-from"
              type="datetime-local"
              value={form.availableFrom}
              disabled={isSubmitting}
              onChange={(e) => {
                const value = e.target.value;
                onChangeForm((prev) => ({ ...prev, availableFrom: value }));
              }}
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            />
            {fieldErrors.availableFrom ? (
              <p className="text-xs font-semibold text-[#e11d48]" role="alert">
                {fieldErrors.availableFrom}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="assignment-due-at"
              className="inline-flex items-center gap-1.5 text-sm font-bold text-[#1e1b4b]"
            >
              <Calendar className="h-4 w-4 text-[#ff6b6b]" />
              Due Date <span className="font-normal text-[#4b5563]">(optional)</span>
            </label>
            <input
              id="assignment-due-at"
              type="datetime-local"
              value={form.dueAt}
              disabled={isSubmitting}
              onChange={(e) => {
                const value = e.target.value;
                onChangeForm((prev) => ({ ...prev, dueAt: value }));
              }}
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            />
            {fieldErrors.dueAt ? (
              <p className="text-xs font-semibold text-[#e11d48]" role="alert">
                {fieldErrors.dueAt}
              </p>
            ) : null}
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#e2ddf8] bg-[#faf9ff] p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#1e1b4b]">
            <SlidersHorizontal className="h-4 w-4 text-[#7c3aed]" />
            Solo Assignment Settings
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-sm font-semibold text-[#1e1b4b]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.enforceQuestionTimer}
                disabled={isSubmitting}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeForm((prev) => ({
                    ...prev,
                    enforceQuestionTimer: checked,
                    enableSpeedBonus: checked ? prev.enableSpeedBonus : false,
                  }));
                }}
                className="h-4 w-4 rounded accent-[#7c3aed]"
              />
              Enforce question timer
            </label>

            <label
              className={`inline-flex items-center gap-2 ${form.enforceQuestionTimer ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}
            >
              <input
                type="checkbox"
                checked={form.enforceQuestionTimer && form.enableSpeedBonus}
                disabled={!form.enforceQuestionTimer || isSubmitting}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeForm((prev) => ({ ...prev, enableSpeedBonus: checked }));
                }}
                className="h-4 w-4 rounded accent-[#7c3aed]"
              />
              Enable speed bonus
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.enableStreakBonus}
                disabled={isSubmitting}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeForm((prev) => ({ ...prev, enableStreakBonus: checked }));
                }}
                className="h-4 w-4 rounded accent-[#7c3aed]"
              />
              Enable streak bonus
            </label>

            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.shuffleQuestions}
                disabled={isSubmitting}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeForm((prev) => ({ ...prev, shuffleQuestions: checked }));
                }}
                className="h-4 w-4 rounded accent-[#7c3aed]"
              />
              Shuffle questions
            </label>

            <label
              className={`inline-flex items-center gap-2 ${
                selectedQuizSupportsShuffleOptions
                  ? 'cursor-pointer'
                  : 'opacity-60 cursor-not-allowed'
              }`}
            >
              <input
                type="checkbox"
                checked={selectedQuizSupportsShuffleOptions && form.shuffleOptions}
                disabled={!selectedQuizSupportsShuffleOptions || isSubmitting}
                onChange={(e) => {
                  const checked = e.target.checked;
                  onChangeForm((prev) => ({ ...prev, shuffleOptions: checked }));
                }}
                className="h-4 w-4 rounded accent-[#7c3aed]"
              />
              <span>
                Shuffle answer options
                {!selectedQuizSupportsShuffleOptions ? ' (fixed for True or False)' : ''}
              </span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#f3f1ff]">
          <p className="text-xs font-medium text-[#4b5563]">
            Assignments are persisted authoritatively in PostgreSQL via Edge Function validation.
          </p>
          <Button
            variant="purple"
            size="lg"
            disabled={isCloudBlocked || isLoading || isSubmitting || eligibleQuizzes.length === 0}
            onClick={onSubmit}
          >
            <Send className="h-4 w-4" />
            {isSubmitting ? 'Creating Assignment...' : 'Create Assignment'}
          </Button>
        </div>
      </Card>

      {quarantineActionMessage ? (
        <StatusNotice
          tone="info"
          title="Quarantine Recovery Update"
          description={quarantineActionMessage}
        />
      ) : null}

      {libraryState?.isCloudActive && quarantinedDrafts.length > 0 ? (
        <Card accent="yellow" className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-[#1e1b4b]">
                <ShieldAlert className="h-4 w-4 text-[#b45309]" />
                Quarantined Local Drafts ({quarantinedDrafts.length})
              </div>
              <p className="text-xs text-[#4b5563]">
                These local drafts do not have verified ownership metadata and cannot be assigned
                until you explicitly confirm and import them into your Cloud Library.
              </p>
            </div>
            <Link
              to="/teacher/quizzes#quarantine-recovery"
              className={getButtonClasses('outline', 'sm')}
            >
              Manage in Quiz Library
            </Link>
          </div>

          <ul className="space-y-2 text-xs">
            {quarantinedDrafts.map((draft) => {
              const checked = selectedQuarantineIds.includes(draft.id);
              return (
                <li
                  key={draft.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3 py-2"
                >
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isImportingQuarantined}
                      onChange={() =>
                        setSelectedQuarantineIds((prev) =>
                          prev.includes(draft.id)
                            ? prev.filter((id) => id !== draft.id)
                            : [...prev, draft.id],
                        )
                      }
                      className="h-4 w-4 rounded accent-[#7c3aed]"
                    />
                    <span className="font-bold text-[#1e1b4b]">{draft.title}</span>
                    <span className="text-[#4b5563]">
                      ({draft.questions.length} Qs &middot; {draft.status})
                    </span>
                  </label>
                  <Badge tone="yellow">Quarantined</Badge>
                </li>
              );
            })}
          </ul>

          {onConfirmImportQuarantined ? (
            <div className="space-y-2.5 pt-2 border-t border-[#fde68a]">
              <label className="flex items-start gap-2 text-xs font-semibold text-[#1e1b4b] cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmQuarantineOwnership}
                  disabled={isImportingQuarantined}
                  onChange={(e) => setConfirmQuarantineOwnership(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[#7c3aed]"
                />
                <span>
                  I confirm the selected local draft(s) belong to me and should be imported into my
                  Cloud Library.
                </span>
              </label>
              <Button
                variant="purple"
                size="sm"
                disabled={
                  !confirmQuarantineOwnership ||
                  selectedQuarantineIds.length === 0 ||
                  isImportingQuarantined
                }
                onClick={async () => {
                  const ids = [...selectedQuarantineIds];
                  await onConfirmImportQuarantined(ids);
                  setSelectedQuarantineIds([]);
                  setConfirmQuarantineOwnership(false);
                }}
              >
                {isImportingQuarantined ? 'Importing Selected...' : 'Confirm & Import Selected'}
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {ineligibleQuizzes.length > 0 ? (
        <Card accent="none" className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#1e1b4b]">
            <AlertTriangle className="h-4 w-4 text-[#d97706]" />
            Unavailable Quizzes ({ineligibleQuizzes.length})
          </div>
          <ul className="space-y-2 text-xs">
            {ineligibleQuizzes.map(({ quiz, eligibility }) => (
              <li
                key={quiz.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e2ddf8] bg-[#faf9ff] px-3 py-2"
              >
                <div className="space-y-0.5">
                  <span className="font-bold text-[#1e1b4b]">{quiz.title}</span>
                  <p className="text-[#4b5563]">
                    {!eligibility.eligible ? eligibility.reason : ''}
                  </p>
                </div>
                <Badge tone={quiz.persistenceSource === 'cloud' ? 'yellow' : 'neutral'}>
                  {quiz.persistenceSource === 'cloud' ? quiz.status : 'Local Only'}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {selectedQuiz ? (
        <Card accent="blue" className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-[#1e1b4b]">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            Selected Cloud Quiz Summary
          </div>
          <p className="text-xs text-[#4b5563]">
            <strong>{selectedQuiz.title}</strong> &middot; {selectedQuiz.subject} &middot;{' '}
            {selectedQuiz.questions.length} question(s) &middot; Cloud UUID{' '}
            <code className="font-mono">{selectedQuiz.id}</code>
          </p>
        </Card>
      ) : null}
    </div>
  );
}
