import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Cloud,
  Gamepad2,
  Layers,
  Lock,
  PlusCircle,
  Save,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Input, StatusNotice, getButtonClasses } from '../../components/ui';
import { GameCatalogGrid } from '../../features/quizzes/GameCatalogGrid';
import { QuestionEditorCard } from '../../features/quizzes/QuestionEditorCard';
import {
  V1_SUBJECT_SUGGESTIONS,
  createBlankQuestion,
  duplicateQuestionItem,
  reorderQuestionList,
} from '../../features/quizzes/questionHelpers';
import type {
  CompetitionMode,
  GameMode,
  GradeLevel,
  Question,
  Quiz,
  QuizStatus,
} from '../../features/quizzes/types';
import {
  evaluateGameTemplateCompatibility,
  getGameById,
  isGameModeSoloAssignmentEnabled,
} from '../../games';
import { quizDraftInputSchema } from '../../schemas/quiz';
import { teacherQuizSyncService, type SaveTeacherQuizResult } from '../../services/quizzes';
import { formatShortDateTime } from '../../utils/format';

interface FormDraftState {
  title: string;
  description: string;
  subject: string;
  gradeLevel: GradeLevel;
  gameMode: GameMode;
  competitionMode: CompetitionMode;
  status: QuizStatus;
  questions: Question[];
}

function buildInitialDraft(templateParam: string | null): FormDraftState {
  const matchedGame = templateParam ? getGameById(templateParam as GameMode) : undefined;
  const gameMode: GameMode = matchedGame?.id ?? 'quick-quiz';
  const initialQuestionType = gameMode === 'true-false' ? 'true_false' : 'multiple_choice';

  return {
    title: '',
    description: '',
    subject: 'Mathematics',
    gradeLevel: 'junior_high',
    gameMode,
    competitionMode: 'individual',
    status: 'draft',
    questions: [createBlankQuestion('draft', 0, initialQuestionType)],
  };
}

function quizToDraftState(quiz: Quiz): FormDraftState {
  return {
    title: quiz.title,
    description: quiz.description,
    subject: quiz.subject,
    gradeLevel: quiz.gradeLevel,
    gameMode: quiz.gameMode,
    competitionMode: quiz.competitionMode,
    status: quiz.status,
    questions: quiz.questions,
  };
}

export function TeacherCreatePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [savedQuizId, setSavedQuizId] = useState<string | null>(null);
  const quizIdParam = searchParams.get('quizId');
  const templateParam = searchParams.get('template');

  const editorKey =
    quizIdParam && quizIdParam !== savedQuizId
      ? `edit:${quizIdParam}`
      : `new:${templateParam ?? ''}`;

  const handleResolvedQuizId = (resolvedId: string) => {
    setSavedQuizId(resolvedId);
    setSearchParams({ quizId: resolvedId }, { replace: true });
  };

  return (
    <TeacherQuizEditor
      key={editorKey}
      quizIdParam={quizIdParam}
      templateParam={templateParam}
      onResolvedQuizId={handleResolvedQuizId}
    />
  );
}

function TeacherQuizEditor({
  quizIdParam,
  templateParam,
  onResolvedQuizId,
}: {
  quizIdParam: string | null;
  templateParam: string | null;
  onResolvedQuizId: (resolvedId: string) => void;
}) {
  const [editingQuizId, setEditingQuizId] = useState<string | null>(quizIdParam);
  const [persistenceSource, setPersistenceSource] = useState<'cloud' | 'local' | null>(null);
  const [loadedQuizParam, setLoadedQuizParam] = useState<string | null>(null);
  const isLoadingQuiz = Boolean(quizIdParam) && loadedQuizParam !== quizIdParam;
  const [isSaving, setIsSaving] = useState(false);
  const [missingQuizError, setMissingQuizError] = useState<string | null>(null);
  const [quarantinedBlocked, setQuarantinedBlocked] = useState(false);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);
  const [draft, setDraft] = useState<FormDraftState>(() => buildInitialDraft(templateParam));
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [questionErrors, setQuestionErrors] = useState<Record<number, string[]>>({});
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);
  const [savedNotice, setSavedNotice] = useState<{
    tone: 'ready' | 'warning';
    title: string;
    description: string;
    savedAt: string;
  } | null>(null);

  useEffect(() => {
    if (!quizIdParam) {
      return;
    }

    let active = true;
    teacherQuizSyncService.loadQuizForEditor(quizIdParam).then((result) => {
      if (!active) return;

      if (result.quiz) {
        setEditingQuizId(result.quiz.id);
        setPersistenceSource(result.source === 'cloud' ? 'cloud' : 'local');
        setDraft(quizToDraftState(result.quiz));
        setMissingQuizError(null);
        setQuarantinedBlocked(false);
        setLoadWarning(
          result.warningMessage
            ? result.requiredDashboardAction
              ? `${result.warningMessage} ${result.requiredDashboardAction}`
              : result.warningMessage
            : null,
        );
        if (result.resolvedCloudId && result.resolvedCloudId !== quizIdParam) {
          onResolvedQuizId(result.resolvedCloudId);
        }
      } else {
        setEditingQuizId(null);
        setQuarantinedBlocked(Boolean(result.quarantinedBlocked));
        setMissingQuizError(
          result.warningMessage ??
            `No saved quiz was found with ID "${quizIdParam}" in Supabase or local browser storage.`,
        );
      }

      setLoadedQuizParam(quizIdParam);
    });

    return () => {
      active = false;
    };
  }, [quizIdParam, onResolvedQuizId]);

  const compatibility = useMemo(
    () =>
      evaluateGameTemplateCompatibility(
        draft.gameMode,
        draft.questions.map((q) => q.type),
        draft.competitionMode,
      ),
    [draft.gameMode, draft.questions, draft.competitionMode],
  );

  const handleQuestionUpdate = (index: number, updated: Question) => {
    setDraft((prev) => ({
      ...prev,
      questions: prev.questions.map((q, idx) => (idx === index ? updated : q)),
    }));
  };

  const handleAddQuestion = (type: 'multiple_choice' | 'true_false') => {
    setDraft((prev) => ({
      ...prev,
      questions: [
        ...prev.questions,
        createBlankQuestion(editingQuizId ?? 'draft', prev.questions.length, type),
      ],
    }));
  };

  const handleDuplicateQuestion = (index: number) => {
    setDraft((prev) => {
      const target = prev.questions[index];
      if (!target) return prev;
      const cloned = duplicateQuestionItem(target, index + 1);
      const next = [...prev.questions];
      next.splice(index + 1, 0, cloned);
      return {
        ...prev,
        questions: next.map((q, idx) => ({ ...q, orderIndex: idx })),
      };
    });
  };

  const handleDeleteQuestion = (index: number) => {
    setDraft((prev) => {
      if (prev.questions.length <= 1) return prev;
      const next = prev.questions
        .filter((_, idx) => idx !== index)
        .map((q, idx) => ({ ...q, orderIndex: idx }));
      return { ...prev, questions: next };
    });
  };

  const handleMoveQuestion = (fromIndex: number, toIndex: number) => {
    setDraft((prev) => ({
      ...prev,
      questions: reorderQuestionList(prev.questions, fromIndex, toIndex),
    }));
  };

  const handleSave = async (overrideStatus?: QuizStatus) => {
    if (isSaving) return;

    const targetStatus = overrideStatus ?? draft.status;
    const normalizedQuestions = draft.questions.map((q, index) => ({
      ...q,
      quizId: editingQuizId ?? 'draft',
      orderIndex: index,
    }));

    const validation = quizDraftInputSchema.safeParse({
      ...draft,
      status: targetStatus,
      questions: normalizedQuestions,
    });

    if (!validation.success) {
      const nextFieldErrors: Record<string, string> = {};
      const nextQuestionErrors: Record<number, string[]> = {};
      const nextSummary: string[] = [];

      for (const issue of validation.error.issues) {
        if (issue.path[0] === 'questions' && typeof issue.path[1] === 'number') {
          const qIndex = issue.path[1];
          nextQuestionErrors[qIndex] = [...(nextQuestionErrors[qIndex] ?? []), issue.message];
          nextSummary.push(`Question ${qIndex + 1}: ${issue.message}`);
        } else {
          const key = String(issue.path[0] ?? 'form');
          if (!nextFieldErrors[key]) {
            nextFieldErrors[key] = issue.message;
          }
          nextSummary.push(issue.message);
        }
      }

      setFieldErrors(nextFieldErrors);
      setQuestionErrors(nextQuestionErrors);
      setSummaryErrors(Array.from(new Set(nextSummary)));
      setSavedNotice(null);
      return;
    }

    setFieldErrors({});
    setQuestionErrors({});
    setSummaryErrors([]);
    setIsSaving(true);

    try {
      const result: SaveTeacherQuizResult = await teacherQuizSyncService.saveQuiz({
        editingQuizId,
        input: {
          ...validation.data,
          gameMode: validation.data.gameMode as GameMode,
        },
      });

      const wasNewOrIdChanged = editingQuizId !== result.quiz.id;
      setEditingQuizId(result.quiz.id);
      setLoadedQuizParam(result.quiz.id);
      setPersistenceSource(result.persistence === 'cloud' ? 'cloud' : 'local');
      setDraft((prev) => ({
        ...prev,
        status: result.quiz.status,
        questions: result.quiz.questions,
      }));

      if (wasNewOrIdChanged) {
        onResolvedQuizId(result.quiz.id);
      }

      if (result.persistence === 'cloud') {
        setLoadWarning(null);
        setSavedNotice({
          tone: 'ready',
          title: `${result.statusTitle}: "${result.quiz.title}"`,
          description: result.statusMessage,
          savedAt: result.quiz.updatedAt,
        });
      } else {
        const desc = result.requiredDashboardAction
          ? `${result.statusMessage} ${result.requiredDashboardAction}`
          : result.statusMessage;
        setSavedNotice({
          tone: 'warning',
          title: `${result.statusTitle}: "${result.quiz.title}"`,
          description: desc,
          savedAt: result.quiz.updatedAt,
        });
      }
    } catch (error) {
      setSavedNotice(null);
      setSummaryErrors([error instanceof Error ? error.message : 'Unable to save quiz.']);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoadingQuiz) {
    return (
      <Card accent="blue" className="mx-auto max-w-xl space-y-3">
        <Badge tone="blue">Loading Quiz</Badge>
        <h1 className="text-2xl font-bold text-[#1e1b4b]">Fetching Quiz From Library</h1>
        <p className="text-sm text-[#4b5563]">
          Bootstrapping Supabase session and loading authoritative quiz data...
        </p>
      </Card>
    );
  }

  if (missingQuizError) {
    return (
      <Card accent={quarantinedBlocked ? 'yellow' : 'coral'} className="mx-auto max-w-xl space-y-4">
        <Badge tone={quarantinedBlocked ? 'yellow' : 'coral'}>
          {quarantinedBlocked ? 'Quarantined Draft' : 'Quiz Not Found'}
        </Badge>
        <h1 className="text-2xl font-bold text-[#1e1b4b]">
          {quarantinedBlocked ? 'Ownership Confirmation Required' : 'Unable to Open Saved Quiz'}
        </h1>
        <p className="text-sm text-[#4b5563]">{missingQuizError}</p>
        <div className="flex flex-wrap gap-3">
          <Link
            to={quarantinedBlocked ? '/teacher/quizzes#quarantine-recovery' : '/teacher/quizzes'}
            className={getButtonClasses('purple', 'md')}
          >
            {quarantinedBlocked ? 'Go to Quarantine Recovery' : 'Back to Quiz Library'}
          </Link>
          <Link to="/teacher/create" className={getButtonClasses('outline', 'md')}>
            Start New Quiz
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="coral">{editingQuizId ? 'Editing Quiz' : 'New Quiz Builder'}</Badge>
            <Badge tone={draft.status === 'ready' ? 'success' : 'yellow'}>
              Status: {draft.status === 'ready' ? 'Ready' : 'Draft'}
            </Badge>
            {persistenceSource ? (
              <Badge tone={persistenceSource === 'cloud' ? 'blue' : 'yellow'}>
                <Cloud className="h-3 w-3" />
                {persistenceSource === 'cloud' ? 'Cloud Synced' : 'Local Only'}
              </Badge>
            ) : null}
          </div>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">
            {editingQuizId ? 'Edit Educational Quiz' : 'Create Educational Game'}
          </h1>
          <p className="text-sm text-[#4b5563]">
            Configure quiz details, choose a game template, and author validated V1 questions.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'md')}>
            <ArrowLeft className="h-4 w-4" />
            Quiz Library
          </Link>
          <Button
            variant="yellow"
            size="md"
            disabled={isSaving}
            onClick={() => handleSave('draft')}
          >
            <Save className="h-4 w-4" />
            {isSaving ? 'Saving...' : 'Save Draft'}
          </Button>
          <Button
            variant="purple"
            size="md"
            disabled={isSaving}
            onClick={() => handleSave('ready')}
          >
            <CheckCircle2 className="h-4 w-4" />
            {isSaving ? 'Saving...' : 'Save as Ready'}
          </Button>
        </div>
      </div>

      {loadWarning ? (
        <StatusNotice
          tone="warning"
          title="Editing Local Draft Copy (Cloud Sync Inactive)"
          description={loadWarning}
        />
      ) : null}

      {savedNotice ? (
        <StatusNotice
          tone={savedNotice.tone}
          title={`${savedNotice.title} (${formatShortDateTime(savedNotice.savedAt)})`}
          description={savedNotice.description}
          action={
            <div className="flex flex-wrap gap-2">
              {savedNotice.tone === 'ready' &&
              persistenceSource === 'cloud' &&
              editingQuizId &&
              draft.status === 'ready' &&
              isGameModeSoloAssignmentEnabled(draft.gameMode) ? (
                <Link
                  to={`/teacher/assignments/new?quizId=${encodeURIComponent(editingQuizId)}`}
                  className={getButtonClasses('purple', 'sm')}
                >
                  Create Assignment
                </Link>
              ) : null}
              <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'sm')}>
                View in Library
              </Link>
            </div>
          }
        />
      ) : null}

      {summaryErrors.length > 0 ? (
        <div
          className="rounded-3xl border-2 border-[#e11d48] bg-[#fff1f2] p-4 text-sm text-[#be123c]"
          role="alert"
        >
          <p className="font-bold">Please fix these issues before saving:</p>
          <ul className="mt-1.5 list-disc pl-5 space-y-0.5 text-xs font-semibold">
            {summaryErrors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <Card accent="purple" className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-bold text-[#1e1b4b]">1. Quiz Details &amp; Template</h2>
          <Badge tone={persistenceSource === 'cloud' ? 'blue' : 'neutral'}>
            {persistenceSource === 'cloud'
              ? 'Synced to Supabase cloud'
              : 'Cloud-first with local fallback'}
          </Badge>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Input
            id="quiz-title"
            label="Quiz Title *"
            placeholder="e.g. Grade 7 Fractions & Ratios Sprint"
            value={draft.title}
            onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
            error={fieldErrors.title}
            maxLength={120}
          />

          <div className="space-y-1.5">
            <label htmlFor="quiz-subject" className="block text-sm font-bold text-[#1e1b4b]">
              Subject *
            </label>
            <input
              id="quiz-subject"
              list="subject-suggestions"
              value={draft.subject}
              onChange={(e) => setDraft((prev) => ({ ...prev, subject: e.target.value }))}
              placeholder="e.g. Mathematics, Biology, History"
              maxLength={60}
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-base font-medium text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            />
            <datalist id="subject-suggestions">
              {V1_SUBJECT_SUGGESTIONS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            {fieldErrors.subject ? (
              <p className="text-xs font-semibold text-[#e11d48]" role="alert">
                {fieldErrors.subject}
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="quiz-description" className="block text-sm font-bold text-[#1e1b4b]">
            Description <span className="font-normal text-[#4b5563]">(optional)</span>
          </label>
          <textarea
            id="quiz-description"
            rows={2}
            maxLength={500}
            value={draft.description}
            onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="Brief learning goal or classroom instructions for this quiz."
            className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-2.5 text-sm font-medium text-[#1e1b4b] placeholder:text-[#9ca3af] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="quiz-grade" className="block text-sm font-bold text-[#1e1b4b]">
              Grade Level
            </label>
            <select
              id="quiz-grade"
              value={draft.gradeLevel}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, gradeLevel: e.target.value as GradeLevel }))
              }
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            >
              <option value="elementary">Elementary School</option>
              <option value="junior_high">Junior High School</option>
              <option value="senior_high">Senior High School</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="quiz-competition" className="block text-sm font-bold text-[#1e1b4b]">
              Competition Mode
            </label>
            <select
              id="quiz-competition"
              value={draft.competitionMode}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  competitionMode: e.target.value as CompetitionMode,
                }))
              }
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            >
              <option value="individual">Individual Leaderboard</option>
              <option value="team_battle">Team Battle (Up to 4 Squads)</option>
            </select>
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#e2ddf8] bg-[#faf9ff] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Gamepad2 className="h-4 w-4 text-[#7c3aed]" />
                <span className="text-sm font-bold text-[#1e1b4b]">
                  Selected Game Template: {compatibility?.game.name ?? draft.gameMode}
                </span>
                <Badge tone={compatibility?.isPlayableNow ? 'success' : 'yellow'}>
                  {compatibility?.isPlayableNow ? 'Playable' : 'Planned · Coming Soon'}
                </Badge>
              </div>
              <p className="text-xs text-[#4b5563]">{compatibility?.compatibilityNote}</p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowTemplatePicker((open) => !open)}
              >
                <Layers className="h-3.5 w-3.5" />
                {showTemplatePicker ? 'Hide 20 Templates' : 'Change Template (20)'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!compatibility?.isLaunchable}
                title="Live gameplay launch is disabled until implemented"
              >
                <Lock className="h-3.5 w-3.5" />
                Launch Disabled
              </Button>
            </div>
          </div>

          {showTemplatePicker ? (
            <div className="pt-3 border-t border-[#e2ddf8]">
              <GameCatalogGrid
                selectedGameMode={draft.gameMode}
                onSelectTemplate={(gameMode) => {
                  setDraft((prev) => {
                    const isUntouchedBlankMc =
                      prev.questions.length === 1 &&
                      prev.questions[0].type === 'multiple_choice' &&
                      prev.questions[0].prompt.trim() === '' &&
                      prev.questions[0].options.every((opt) => opt.label.trim() === '');

                    const nextQuestions =
                      gameMode === 'true-false' && isUntouchedBlankMc
                        ? [createBlankQuestion(editingQuizId ?? 'draft', 0, 'true_false')]
                        : prev.questions;

                    return { ...prev, gameMode, questions: nextQuestions };
                  });
                  setShowTemplatePicker(false);
                }}
              />
            </div>
          ) : null}
        </div>
      </Card>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[#1e1b4b]">
              2. Questions ({draft.questions.length})
            </h2>
            <p className="text-xs text-[#4b5563]">
              {draft.gameMode === 'true-false'
                ? 'True or False template requires True / False statements only.'
                : 'V1 editor supports Multiple Choice and True / False questions. Sequence, matching, and ordering mechanics are planned for future sprints.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="purple"
              size="sm"
              disabled={draft.gameMode === 'true-false'}
              title={
                draft.gameMode === 'true-false'
                  ? 'True or False assignments support True / False statements only'
                  : undefined
              }
              onClick={() => handleAddQuestion('multiple_choice')}
            >
              <PlusCircle className="h-4 w-4" />
              Add Multiple Choice
            </Button>
            <Button variant="blue" size="sm" onClick={() => handleAddQuestion('true_false')}>
              <PlusCircle className="h-4 w-4" />
              Add True / False
            </Button>
          </div>
        </div>

        <div className="space-y-5">
          {draft.questions.map((question, index) => (
            <QuestionEditorCard
              key={question.id}
              question={question}
              index={index}
              totalQuestions={draft.questions.length}
              errors={questionErrors[index]}
              onChange={(updated) => handleQuestionUpdate(index, updated)}
              onDuplicate={() => handleDuplicateQuestion(index)}
              onDelete={() => handleDeleteQuestion(index)}
              onMoveUp={() => handleMoveQuestion(index, index - 1)}
              onMoveDown={() => handleMoveQuestion(index, index + 1)}
            />
          ))}
        </div>
      </section>

      <Card accent="blue" className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs font-medium text-[#4b5563]">
          Saves directly to Supabase when authenticated, or preserves drafts locally with an
          explicit sync warning if cloud persistence is offline or disabled.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <Button
            variant="yellow"
            size="md"
            disabled={isSaving}
            onClick={() => handleSave('draft')}
          >
            <Save className="h-4 w-4" />
            {isSaving ? 'Saving...' : 'Save Draft'}
          </Button>
          <Button
            variant="purple"
            size="md"
            disabled={isSaving}
            onClick={() => handleSave('ready')}
          >
            <CheckCircle2 className="h-4 w-4" />
            {isSaving ? 'Saving...' : 'Save as Ready'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
