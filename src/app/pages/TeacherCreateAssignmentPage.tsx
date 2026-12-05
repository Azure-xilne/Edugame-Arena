import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AssignmentCreateView,
  copyTextToClipboard,
  createDefaultAssignmentFormState,
  evaluateQuizAssignmentEligibility,
  validateAssignmentForm,
  type AssignmentFormState,
} from '../../features/assignments';
import { assignmentService, type CreateQuizAssignmentResult } from '../../services/assignments';
import { teacherQuizSyncService, type TeacherQuizLibraryState } from '../../services/quizzes';

export function TeacherCreateAssignmentPage() {
  const [searchParams] = useSearchParams();
  const preselectedQuizIdParam = searchParams.get('quizId');

  const [isLoading, setIsLoading] = useState(true);
  const [libraryState, setLibraryState] = useState<TeacherQuizLibraryState | null>(null);
  const [form, setForm] = useState<AssignmentFormState>(() => createDefaultAssignmentFormState(''));
  const [preselectedIneligibleReason, setPreselectedIneligibleReason] = useState<string | null>(
    null,
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdAssignment, setCreatedAssignment] = useState<CreateQuizAssignmentResult | null>(
    null,
  );
  const [copiedCode, setCopiedCode] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);

  const applyLoadedLibrary = useCallback(
    (state: TeacherQuizLibraryState) => {
      setLibraryState(state);

      if (!preselectedQuizIdParam) {
        setPreselectedIneligibleReason(null);
        return;
      }

      const matched = state.quizzes.find(
        (q) => q.id === preselectedQuizIdParam || q.legacyLocalId === preselectedQuizIdParam,
      );

      if (!matched) {
        setPreselectedIneligibleReason(
          `Quiz "${preselectedQuizIdParam}" is not available in your cloud quiz library.`,
        );
        return;
      }

      const eligibility = evaluateQuizAssignmentEligibility(matched);
      if (!eligibility.eligible) {
        setPreselectedIneligibleReason(eligibility.reason);
        return;
      }

      setPreselectedIneligibleReason(null);
      setForm((prev) => ({
        ...prev,
        quizId: prev.quizId || matched.id,
      }));
    },
    [preselectedQuizIdParam],
  );

  const reloadLibrary = useCallback(async () => {
    setIsLoading(true);
    const nextState = await teacherQuizSyncService.loadQuizzes();
    applyLoadedLibrary(nextState);
    setIsLoading(false);
  }, [applyLoadedLibrary]);

  useEffect(() => {
    let active = true;
    teacherQuizSyncService.loadQuizzes().then((nextState) => {
      if (!active) return;
      applyLoadedLibrary(nextState);
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [applyLoadedLibrary]);

  const handleSubmit = async () => {
    if (isSubmitting) return;

    const selectedQuiz = libraryState?.quizzes.find((quiz) => quiz.id === form.quizId) ?? null;

    const validation = validateAssignmentForm(form, selectedQuiz);
    if (!validation.valid || !validation.payload) {
      setFieldErrors(validation.errors);
      setSummaryErrors(validation.summaryErrors);
      setSubmitError(null);
      return;
    }

    setFieldErrors({});
    setSummaryErrors([]);
    setSubmitError(null);
    setIsSubmitting(true);

    try {
      const created = await assignmentService.createQuizAssignment(validation.payload);
      setCreatedAssignment(created);
      setCopiedCode(false);
      setCopyMessage(null);
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : 'Unable to create assignment in Supabase.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    const res = await copyTextToClipboard(code);
    setCopiedCode(res.ok);
    setCopyMessage(res.message);
  };

  const handleCreateAnother = () => {
    setCreatedAssignment(null);
    setForm(createDefaultAssignmentFormState(''));
    setFieldErrors({});
    setSummaryErrors([]);
    setSubmitError(null);
    setCopiedCode(false);
    setCopyMessage(null);
  };

  return (
    <AssignmentCreateView
      isLoading={isLoading}
      libraryState={libraryState}
      form={form}
      preselectedIneligibleReason={preselectedIneligibleReason}
      fieldErrors={fieldErrors}
      summaryErrors={summaryErrors}
      submitError={submitError}
      isSubmitting={isSubmitting}
      createdAssignment={createdAssignment}
      copiedCode={copiedCode}
      copyMessage={copyMessage}
      onRetrySync={reloadLibrary}
      onChangeForm={setForm}
      onSubmit={handleSubmit}
      onCopyCode={handleCopyCode}
      onCreateAnother={handleCreateAnother}
    />
  );
}
