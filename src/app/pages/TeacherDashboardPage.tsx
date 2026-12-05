import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ClipboardList,
  Clock,
  Cloud,
  FileText,
  FolderKanban,
  Gamepad2,
  PlusCircle,
  RefreshCw,
  Send,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { evaluateQuizAssignmentEligibility } from '../../features/assignments';
import { getOrCreateGuestTeacherProfile } from '../../features/auth';
import { getGameById } from '../../games';
import { teacherQuizSyncService, type TeacherQuizLibraryState } from '../../services/quizzes';
import { formatGradeLevelLabel, formatShortDateTime } from '../../utils/format';

export function TeacherDashboardPage() {
  const [teacherProfile] = useState(() => getOrCreateGuestTeacherProfile());
  const [libraryState, setLibraryState] = useState<TeacherQuizLibraryState | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadLibrary = useCallback(async () => {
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

  const quizzes = libraryState?.quizzes ?? [];
  const draftCount = quizzes.filter((q) => q.status === 'draft').length;
  const readyCount = quizzes.filter((q) => q.status === 'ready').length;
  const totalQuestions = quizzes.reduce((sum, quiz) => sum + quiz.questions.length, 0);
  const recentQuizzes = quizzes.slice(0, 4);

  const noticeTone = !libraryState
    ? 'info'
    : libraryState.syncState === 'cloud_synced'
      ? 'ready'
      : libraryState.syncState === 'local_fallback_unconfigured'
        ? 'info'
        : 'warning';

  return (
    <div className="space-y-6">
      <section className="rounded-3xl border-2 border-[#e2ddf8] bg-white p-6 sm:p-8 shadow-[0_10px_28px_-10px_rgba(109,40,217,0.14)]">
        <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="purple">
                <UserCheck className="h-3.5 w-3.5" />
                {teacherProfile.displayName}
              </Badge>
              {libraryState?.isCloudActive && libraryState.authUserId ? (
                <Badge tone="blue">
                  <Cloud className="h-3.5 w-3.5" />
                  Cloud ID: {libraryState.authUserId.slice(0, 8)}
                </Badge>
              ) : (
                <span className="rounded-full bg-[#f3f1ff] px-3 py-1 font-mono text-[11px] font-bold text-[#5b21b6]">
                  Local ID: {teacherProfile.teacherId.slice(0, 14)}
                </span>
              )}
            </div>
            <h1 className="text-3xl font-bold text-[#1e1b4b]">Welcome to Your Teacher Hub</h1>
            <p className="max-w-2xl text-sm text-[#4b5563]">
              Create classroom quizzes, pick from the 20 EduGame Arena templates, and manage your
              question sets with automatic cloud synchronization when connected.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <Link to="/teacher/create" className={getButtonClasses('purple', 'lg')}>
              <PlusCircle className="h-5 w-5" />
              Create New Game
            </Link>
            <Link to="/teacher/assignments" className={getButtonClasses('yellow', 'lg')}>
              <ClipboardList className="h-5 w-5" />
              Assignments
            </Link>
            <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'lg')}>
              <FolderKanban className="h-5 w-5" />
              Quiz Library
            </Link>
          </div>
        </div>
      </section>

      {isLoading && !libraryState ? (
        <StatusNotice
          tone="info"
          title="Synchronizing Teacher Profile & Quizzes"
          description="Verifying Supabase session, profile bootstrap, and saved quizzes..."
        />
      ) : libraryState ? (
        <StatusNotice
          tone={noticeTone}
          title={libraryState.statusTitle}
          description={
            libraryState.requiredDashboardAction
              ? `${libraryState.statusMessage} ${libraryState.requiredDashboardAction}`
              : libraryState.statusMessage
          }
          action={
            libraryState.syncState !== 'cloud_synced' ? (
              <Button variant="outline" size="sm" onClick={loadLibrary} disabled={isLoading}>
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
          title="Local Draft Storage Notice"
          description={libraryState.localDiagnostics.errorMessage}
        />
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card accent="purple" className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-[#4b5563]">
            Total Saved Quizzes
          </p>
          <p className="font-display text-3xl font-bold text-[#1e1b4b]">{quizzes.length}</p>
          <p className="text-xs text-[#4b5563]">
            {libraryState?.isCloudActive ? 'Synced with Supabase' : 'Saved in this browser'}
          </p>
        </Card>

        <Card accent="yellow" className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-[#4b5563]">
            Drafts In Progress
          </p>
          <p className="font-display text-3xl font-bold text-[#854d0e]">{draftCount}</p>
          <p className="text-xs text-[#4b5563]">Ready for further editing</p>
        </Card>

        <Card accent="blue" className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-[#4b5563]">Marked Ready</p>
          <p className="font-display text-3xl font-bold text-[#1d4ed8]">{readyCount}</p>
          <p className="text-xs text-[#4b5563]">Prepared for upcoming play</p>
        </Card>

        <Card accent="coral" className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-[#4b5563]">
            Authored Questions
          </p>
          <p className="font-display text-3xl font-bold text-[#be123c]">{totalQuestions}</p>
          <p className="text-xs text-[#4b5563]">Across all saved quizzes</p>
        </Card>
      </div>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-bold text-[#1e1b4b]">Recent Quizzes</h2>
          <div className="flex flex-wrap gap-2">
            <Link to="/teacher/quizzes" className={getButtonClasses('ghost', 'sm')}>
              View All Quizzes
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/teacher/quizzes#game-catalog" className={getButtonClasses('outline', 'sm')}>
              <Gamepad2 className="h-4 w-4" />
              Browse 20 Game Templates
            </Link>
          </div>
        </div>

        {recentQuizzes.length === 0 ? (
          <Card accent="purple" className="py-10 text-center space-y-4">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#ede9fe] text-[#7c3aed]">
              <Sparkles className="h-7 w-7" />
            </div>
            <div className="space-y-1">
              <h3 className="text-xl font-bold text-[#1e1b4b]">No quizzes created yet</h3>
              <p className="mx-auto max-w-md text-sm text-[#4b5563]">
                Start your first classroom quiz in under a minute. Add multiple-choice or true/false
                questions, pick a game template, and save your draft.
              </p>
            </div>
            <div>
              <Link to="/teacher/create" className={getButtonClasses('purple', 'md')}>
                <PlusCircle className="h-4 w-4" />
                Create Your First Quiz
              </Link>
            </div>
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {recentQuizzes.map((quiz) => {
              const template = getGameById(quiz.gameMode);
              return (
                <Card
                  key={quiz.id}
                  accent={template?.accentColor ?? 'purple'}
                  interactive
                  className="flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={quiz.status === 'ready' ? 'success' : 'yellow'}>
                          {quiz.status === 'ready' ? 'Ready Draft' : 'Draft'}
                        </Badge>
                        <Badge tone={quiz.persistenceSource === 'cloud' ? 'blue' : 'neutral'}>
                          {quiz.persistenceSource === 'cloud' ? 'Cloud' : 'Local Only'}
                        </Badge>
                      </div>
                      <Badge tone="neutral">
                        {template?.name ?? quiz.gameMode} &middot; Planned
                      </Badge>
                    </div>
                    <h3 className="text-lg font-bold text-[#1e1b4b]">{quiz.title}</h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-[#4b5563]">
                      <span className="inline-flex items-center gap-1">
                        <BookOpen className="h-3.5 w-3.5" />
                        {quiz.subject} &middot; {formatGradeLevelLabel(quiz.gradeLevel)}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <FileText className="h-3.5 w-3.5" />
                        {quiz.questions.length}{' '}
                        {quiz.questions.length === 1 ? 'question' : 'questions'}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        Updated {formatShortDateTime(quiz.updatedAt)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#f3f1ff]">
                    <Link
                      to={`/teacher/create?quizId=${encodeURIComponent(quiz.id)}`}
                      className={getButtonClasses('purple', 'sm')}
                    >
                      Edit Quiz
                    </Link>
                    {evaluateQuizAssignmentEligibility(quiz).eligible ? (
                      <Link
                        to={`/teacher/assignments/new?quizId=${encodeURIComponent(quiz.id)}`}
                        className={getButtonClasses('yellow', 'sm')}
                      >
                        <Send className="h-3.5 w-3.5" />
                        Create Assignment
                      </Link>
                    ) : (
                      <span className="text-xs font-semibold text-[#4b5563]">
                        {quiz.persistenceSource !== 'cloud'
                          ? 'Cloud sync required to assign'
                          : 'Save as Ready Quick Quiz to assign'}
                      </span>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
