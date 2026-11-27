import { useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Gamepad2, Layers, Lock, PlusCircle, Save } from 'lucide-react';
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
  QuizStatus,
} from '../../features/quizzes/types';
import { evaluateGameTemplateCompatibility, getGameById } from '../../games';
import { quizDraftInputSchema } from '../../schemas/quiz';
import { quizRepository } from '../../services/quizzes';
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

  return {
    title: '',
    description: '',
    subject: 'Mathematics',
    gradeLevel: 'junior_high',
    gameMode,
    competitionMode: 'individual',
    status: 'draft',
    questions: [createBlankQuestion('draft', 0, 'multiple_choice')],
  };
}

function loadInitialEditorState(quizIdParam: string | null, templateParam: string | null) {
  if (!quizIdParam) {
    return {
      editingQuizId: null as string | null,
      missingQuizError: null as string | null,
      draft: buildInitialDraft(templateParam),
    };
  }

  const existing = quizRepository.getQuiz(quizIdParam);
  if (!existing) {
    return {
      editingQuizId: null as string | null,
      missingQuizError: `No saved quiz was found with ID "${quizIdParam}" in this browser's storage.`,
      draft: buildInitialDraft(templateParam),
    };
  }

  return {
    editingQuizId: existing.id,
    missingQuizError: null as string | null,
    draft: {
      title: existing.title,
      description: existing.description,
      subject: existing.subject,
      gradeLevel: existing.gradeLevel,
      gameMode: existing.gameMode,
      competitionMode: existing.competitionMode,
      status: existing.status,
      questions: existing.questions,
    },
  };
}

export function TeacherCreatePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [createdQuizId, setCreatedQuizId] = useState<string | null>(null);
  const quizIdParam = searchParams.get('quizId');
  const templateParam = searchParams.get('template');

  const editorKey =
    quizIdParam && quizIdParam !== createdQuizId
      ? `edit:${quizIdParam}`
      : `new:${templateParam ?? ''}`;

  const handleCreated = (newId: string) => {
    setCreatedQuizId(newId);
    setSearchParams({ quizId: newId }, { replace: true });
  };

  return (
    <TeacherQuizEditor
      key={editorKey}
      quizIdParam={quizIdParam}
      templateParam={templateParam}
      onCreated={handleCreated}
    />
  );
}

function TeacherQuizEditor({
  quizIdParam,
  templateParam,
  onCreated,
}: {
  quizIdParam: string | null;
  templateParam: string | null;
  onCreated: (newId: string) => void;
}) {
  const initial = useState(() => loadInitialEditorState(quizIdParam, templateParam))[0];
  const [editingQuizId, setEditingQuizId] = useState<string | null>(initial.editingQuizId);
  const [missingQuizError] = useState<string | null>(initial.missingQuizError);
  const [draft, setDraft] = useState<FormDraftState>(initial.draft);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [questionErrors, setQuestionErrors] = useState<Record<number, string[]>>({});
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);
  const [savedNotice, setSavedNotice] = useState<{ title: string; savedAt: string } | null>(null);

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

  const handleSave = (overrideStatus?: QuizStatus) => {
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

    try {
      if (editingQuizId) {
        const updated = quizRepository.updateQuiz(editingQuizId, {
          ...validation.data,
          gameMode: validation.data.gameMode as GameMode,
        });
        setDraft((prev) => ({
          ...prev,
          status: updated.status,
          questions: updated.questions,
        }));
        setSavedNotice({
          title: `Updated "${updated.title}"`,
          savedAt: updated.updatedAt,
        });
      } else {
        const created = quizRepository.createQuiz({
          ...validation.data,
          gameMode: validation.data.gameMode as GameMode,
        });
        setEditingQuizId(created.id);
        setDraft((prev) => ({
          ...prev,
          status: created.status,
          questions: created.questions,
        }));
        onCreated(created.id);
        setSavedNotice({
          title: `Created "${created.title}"`,
          savedAt: created.updatedAt,
        });
      }
    } catch (error) {
      setSummaryErrors([
        error instanceof Error ? error.message : 'Unable to save quiz to localStorage.',
      ]);
    }
  };

  if (missingQuizError) {
    return (
      <Card accent="coral" className="mx-auto max-w-xl space-y-4">
        <Badge tone="coral">Quiz Not Found</Badge>
        <h1 className="text-2xl font-bold text-[#1e1b4b]">Unable to Open Saved Quiz</h1>
        <p className="text-sm text-[#4b5563]">{missingQuizError}</p>
        <div className="flex flex-wrap gap-3">
          <Link to="/teacher/quizzes" className={getButtonClasses('purple', 'md')}>
            Back to Quiz Library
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
            <Badge tone="coral">{editingQuizId ? 'Editing Saved Draft' : 'New Quiz Builder'}</Badge>
            <Badge tone={draft.status === 'ready' ? 'success' : 'yellow'}>
              Status: {draft.status === 'ready' ? 'Ready' : 'Draft'}
            </Badge>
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
          <Button variant="yellow" size="md" onClick={() => handleSave('draft')}>
            <Save className="h-4 w-4" />
            Save Draft
          </Button>
          <Button variant="purple" size="md" onClick={() => handleSave('ready')}>
            <CheckCircle2 className="h-4 w-4" />
            Save as Ready
          </Button>
        </div>
      </div>

      {savedNotice ? (
        <StatusNotice
          tone="ready"
          title={`${savedNotice.title} (${formatShortDateTime(savedNotice.savedAt)})`}
          description="Saved to this browser's localStorage. You can refresh this page or return to the Quiz Library at any time. Cloud sync arrives in Sprint 3."
          action={
            <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'sm')}>
              View in Library
            </Link>
          }
        />
      ) : null}

      {summaryErrors.length > 0 ? (
        <div
          className="rounded-3xl border-2 border-[#e11d48] bg-[#fff1f2] p-4 text-sm text-[#be123c]"
          role="alert"
        >
          <p className="font-bold">Please fix these fields before saving:</p>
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
          <Badge tone="neutral">Saved locally in browser</Badge>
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
                  setDraft((prev) => ({ ...prev, gameMode }));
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
              V1 editor supports <strong>Multiple Choice</strong> and <strong>True / False</strong>{' '}
              questions. Sequence, matching, and ordering mechanics are planned for future sprints.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="purple" size="sm" onClick={() => handleAddQuestion('multiple_choice')}>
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
          Drafts save locally to this browser&apos;s <code>localStorage</code>. Cloud sync arrives
          in Sprint 3.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <Button variant="yellow" size="md" onClick={() => handleSave('draft')}>
            <Save className="h-4 w-4" />
            Save Draft
          </Button>
          <Button variant="purple" size="md" onClick={() => handleSave('ready')}>
            <CheckCircle2 className="h-4 w-4" />
            Save as Ready
          </Button>
        </div>
      </Card>
    </div>
  );
}
