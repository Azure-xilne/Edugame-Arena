import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ClipboardList,
  Clock,
  Cloud,
  Copy,
  FileText,
  Gamepad2,
  Lock,
  Pencil,
  PlusCircle,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Input, StatusNotice, getButtonClasses } from '../../components/ui';
import { evaluateQuizAssignmentEligibility } from '../../features/assignments';
import { GameCatalogGrid } from '../../features/quizzes/GameCatalogGrid';
import type { Quiz, QuizStatus } from '../../features/quizzes/types';
import { getGameById } from '../../games';
import { teacherQuizSyncService, type TeacherQuizLibraryState } from '../../services/quizzes';
import { formatGradeLevelLabel, formatShortDateTime } from '../../utils/format';

export function TeacherQuizzesPage() {
  const [libraryState, setLibraryState] = useState<TeacherQuizLibraryState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | QuizStatus>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [busyQuizId, setBusyQuizId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{
    tone: 'ready' | 'warning';
    title: string;
    description: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshQuizzes = useCallback(async () => {
    setIsLoading(true);
    const nextState = await teacherQuizSyncService.loadQuizzes();
    setLibraryState(nextState);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    teacherQuizSyncService.loadQuizzes().then((nextState) => {
      if (!active) return;
      setLibraryState(nextState);
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const quizzes = useMemo(() => libraryState?.quizzes ?? [], [libraryState?.quizzes]);

  const availableSubjects = useMemo(() => {
    const subjects = new Set<string>();
    for (const quiz of quizzes) {
      subjects.add(quiz.subject);
    }
    return Array.from(subjects).sort((a, b) => a.localeCompare(b));
  }, [quizzes]);

  const filteredQuizzes = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return quizzes.filter((quiz) => {
      if (statusFilter !== 'all' && quiz.status !== statusFilter) return false;
      if (subjectFilter !== 'all' && quiz.subject !== subjectFilter) return false;
      if (
        normalizedQuery &&
        !quiz.title.toLowerCase().includes(normalizedQuery) &&
        !quiz.subject.toLowerCase().includes(normalizedQuery)
      ) {
        return false;
      }
      return true;
    });
  }, [quizzes, searchQuery, statusFilter, subjectFilter]);

  const handleDuplicate = async (quiz: Quiz) => {
    setBusyQuizId(quiz.id);
    setActionError(null);
    try {
      const result = await teacherQuizSyncService.duplicateQuiz(quiz);
      setActionMessage({
        tone: result.persistence === 'cloud' ? 'ready' : 'warning',
        title: result.statusTitle,
        description: `Duplicated "${quiz.title}" as "${result.quiz.title}". ${result.statusMessage}`,
      });
      await refreshQuizzes();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to duplicate quiz.');
    } finally {
      setBusyQuizId(null);
    }
  };

  const handleConfirmDelete = async (quiz: Quiz) => {
    setBusyQuizId(quiz.id);
    setActionError(null);
    try {
      const result = await teacherQuizSyncService.deleteQuiz(quiz);
      setPendingDeleteId(null);
      if (result.deleted) {
        setActionMessage({
          tone: result.persistence === 'cloud' ? 'ready' : 'warning',
          title: 'Library Updated',
          description: result.statusMessage,
        });
        await refreshQuizzes();
      } else {
        setActionError('Quiz could not be found or was already removed.');
      }
    } catch (error) {
      setPendingDeleteId(null);
      setActionError(error instanceof Error ? error.message : 'Unable to delete quiz.');
    } finally {
      setBusyQuizId(null);
    }
  };

  const resetFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setSubjectFilter('all');
  };

  const syncNoticeTone = !libraryState
    ? 'info'
    : libraryState.syncState === 'cloud_synced'
      ? 'ready'
      : libraryState.syncState === 'local_fallback_unconfigured'
        ? 'info'
        : 'warning';

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="blue">Teacher Quiz Library</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Saved Quizzes &amp; Templates</h1>
          <p className="text-sm text-[#4b5563]">
            Search, edit, duplicate, or archive quizzes with Supabase cloud persistence and safe
            browser-local fallback.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Link to="/teacher/assignments" className={getButtonClasses('outline', 'md')}>
            <ClipboardList className="h-4 w-4" />
            Assignments
          </Link>
          <Link to="/teacher/create" className={getButtonClasses('purple', 'md')}>
            <PlusCircle className="h-4 w-4" />
            Create New Quiz
          </Link>
        </div>
      </div>

      {isLoading && !libraryState ? (
        <StatusNotice
          tone="info"
          title="Loading Teacher Quiz Library"
          description="Bootstrapping Supabase teacher profile and checking saved quizzes..."
        />
      ) : libraryState ? (
        <StatusNotice
          tone={syncNoticeTone}
          title={libraryState.statusTitle}
          description={
            libraryState.requiredDashboardAction
              ? `${libraryState.statusMessage} ${libraryState.requiredDashboardAction}`
              : libraryState.statusMessage
          }
          action={
            libraryState.syncState !== 'cloud_synced' ? (
              <Button variant="outline" size="sm" onClick={refreshQuizzes} disabled={isLoading}>
                <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                Retry Cloud Sync
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {libraryState?.localDiagnostics.errorMessage ? (
        <StatusNotice
          tone="warning"
          title="Storage Recovery Notice"
          description={libraryState.localDiagnostics.errorMessage}
        />
      ) : null}

      {actionError ? (
        <StatusNotice tone="warning" title="Action Failed" description={actionError} />
      ) : null}

      {actionMessage ? (
        <StatusNotice
          tone={actionMessage.tone}
          title={actionMessage.title}
          description={actionMessage.description}
        />
      ) : null}

      <Card accent="purple" className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="md:col-span-1">
            <label htmlFor="quiz-search" className="block text-sm font-bold text-[#1e1b4b] mb-1.5">
              Search by Title
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#4b5563]"
                aria-hidden="true"
              />
              <Input
                id="quiz-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search quiz title..."
                className="pl-10"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="status-filter"
              className="block text-sm font-bold text-[#1e1b4b] mb-1.5"
            >
              Draft Status
            </label>
            <select
              id="status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | QuizStatus)}
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            >
              <option value="all">All Statuses</option>
              <option value="draft">Draft</option>
              <option value="ready">Ready</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="subject-filter"
              className="block text-sm font-bold text-[#1e1b4b] mb-1.5"
            >
              Subject
            </label>
            <select
              id="subject-filter"
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-3 text-sm font-semibold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
            >
              <option value="all">All Subjects</option>
              {availableSubjects.map((subject) => (
                <option key={subject} value={subject}>
                  {subject}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="text-xs font-medium text-[#4b5563]">
          {libraryState?.isCloudActive
            ? 'Cloud-synced quizzes use authoritative Supabase UUIDs. Any failed or offline local drafts remain preserved separately in browser storage.'
            : 'Currently displaying browser-local drafts because cloud synchronization is inactive or unavailable.'}
        </p>
      </Card>

      {!isLoading && quizzes.length === 0 ? (
        <Card accent="yellow" className="py-10 text-center space-y-4">
          <h2 className="text-xl font-bold text-[#1e1b4b]">Your Quiz Library Is Empty</h2>
          <p className="mx-auto max-w-md text-sm text-[#4b5563]">
            Create your first educational quiz draft or pick any game template below to get started.
          </p>
          <div>
            <Link to="/teacher/create" className={getButtonClasses('purple', 'md')}>
              <PlusCircle className="h-4 w-4" />
              Create First Quiz
            </Link>
          </div>
        </Card>
      ) : filteredQuizzes.length === 0 && !isLoading ? (
        <Card accent="blue" className="py-8 text-center space-y-3">
          <h2 className="text-lg font-bold text-[#1e1b4b]">No quizzes match those filters</h2>
          <p className="text-sm text-[#4b5563]">
            Try clearing your search term or switching status and subject filters.
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={resetFilters}>
              Clear Filters
            </Button>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredQuizzes.map((quiz) => {
            const game = getGameById(quiz.gameMode);
            const isDeleting = pendingDeleteId === quiz.id;
            const isBusy = busyQuizId === quiz.id;
            const isPlayable = game?.status === 'playable';

            return (
              <Card
                key={quiz.id}
                accent={game?.accentColor ?? 'purple'}
                className="flex flex-col justify-between gap-4"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={quiz.status === 'ready' ? 'success' : 'yellow'}>
                        {quiz.status === 'ready' ? 'Ready Draft' : 'Draft'}
                      </Badge>
                      <Badge tone={quiz.persistenceSource === 'cloud' ? 'blue' : 'yellow'}>
                        <Cloud className="h-3 w-3" />
                        {quiz.persistenceSource === 'cloud' ? 'Cloud Synced' : 'Local Only'}
                      </Badge>
                    </div>
                    <Badge tone="purple">
                      <Gamepad2 className="h-3.5 w-3.5" />
                      {game?.name ?? quiz.gameMode} &middot; {isPlayable ? 'Playable' : 'Planned'}
                    </Badge>
                  </div>

                  <div>
                    <h2 className="text-xl font-bold text-[#1e1b4b]">{quiz.title}</h2>
                    {quiz.description ? (
                      <p className="mt-1 text-sm text-[#4b5563] line-clamp-2">{quiz.description}</p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-[#4b5563]">
                    <span className="inline-flex items-center gap-1">
                      <BookOpen className="h-3.5 w-3.5" />
                      {quiz.subject}
                    </span>
                    <span>{formatGradeLevelLabel(quiz.gradeLevel)}</span>
                    <span className="inline-flex items-center gap-1">
                      <FileText className="h-3.5 w-3.5" />
                      {quiz.questions.length}{' '}
                      {quiz.questions.length === 1 ? 'question' : 'questions'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" />
                      Modified {formatShortDateTime(quiz.updatedAt)}
                    </span>
                  </div>
                </div>

                {isDeleting ? (
                  <div className="rounded-2xl border-2 border-[#fecdd3] bg-[#fff1f2] p-3.5 space-y-3">
                    <p className="text-xs font-bold text-[#be123c]">
                      {quiz.persistenceSource === 'cloud'
                        ? `Archive "${quiz.title}" from your Supabase cloud library?`
                        : `Delete "${quiz.title}" permanently from this browser?`}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="coral"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => handleConfirmDelete(quiz)}
                      >
                        {isBusy ? 'Removing...' : 'Confirm Delete'}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setPendingDeleteId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#f3f1ff]">
                    <div className="flex flex-wrap gap-2">
                      <Link
                        to={`/teacher/create?quizId=${encodeURIComponent(quiz.id)}`}
                        className={getButtonClasses('purple', 'sm')}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </Link>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => handleDuplicate(quiz)}
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Duplicate
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        className="text-[#be123c] hover:bg-[#ffe4e6] hover:text-[#be123c]"
                        onClick={() => setPendingDeleteId(quiz.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    </div>

                    {(() => {
                      const eligibility = evaluateQuizAssignmentEligibility(quiz);
                      if (eligibility.eligible) {
                        return (
                          <Link
                            to={`/teacher/assignments/new?quizId=${encodeURIComponent(quiz.id)}`}
                            className={getButtonClasses('yellow', 'sm')}
                          >
                            <Send className="h-3.5 w-3.5" />
                            Create Assignment
                          </Link>
                        );
                      }

                      return (
                        <Button variant="outline" size="sm" disabled title={eligibility.reason}>
                          <Lock className="h-3.5 w-3.5" />
                          {eligibility.code === 'local_only_quiz'
                            ? 'Cloud Sync Required'
                            : eligibility.code === 'quiz_not_ready'
                              ? 'Ready Status Required'
                              : 'Quick Quiz Only'}
                        </Button>
                      );
                    })()}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <section id="game-catalog" className="space-y-4 pt-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-2xl font-bold text-[#1e1b4b]">20 Educational Game Templates</h2>
            <p className="text-sm text-[#4b5563]">
              Pick any template to start a quiz draft. Unimplemented games are marked{' '}
              <strong>Planned · Coming Soon</strong> and cannot be launched live yet.
            </p>
          </div>
          <Badge tone="purple">20 Templates</Badge>
        </div>

        <GameCatalogGrid />
      </section>
    </div>
  );
}
