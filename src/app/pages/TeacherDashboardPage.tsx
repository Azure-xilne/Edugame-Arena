import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Clock,
  FileText,
  FolderKanban,
  Gamepad2,
  PlusCircle,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { getOrCreateGuestTeacherProfile } from '../../features/auth';
import { getGameById } from '../../games';
import { quizRepository } from '../../services/quizzes';
import { formatGradeLevelLabel, formatShortDateTime } from '../../utils/format';

export function TeacherDashboardPage() {
  const [teacherProfile] = useState(() => getOrCreateGuestTeacherProfile());
  const diagnostics = useMemo(() => quizRepository.inspectQuizzes(), []);
  const quizzes = diagnostics.quizzes;

  const draftCount = quizzes.filter((q) => q.status === 'draft').length;
  const readyCount = quizzes.filter((q) => q.status === 'ready').length;
  const totalQuestions = quizzes.reduce((sum, quiz) => sum + quiz.questions.length, 0);
  const recentQuizzes = quizzes.slice(0, 4);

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
              <span className="rounded-full bg-[#f3f1ff] px-3 py-1 font-mono text-[11px] font-bold text-[#5b21b6]">
                ID: {teacherProfile.teacherId.slice(0, 14)}
              </span>
            </div>
            <h1 className="text-3xl font-bold text-[#1e1b4b]">Welcome to Your Teacher Hub</h1>
            <p className="max-w-2xl text-sm text-[#4b5563]">
              Create classroom quizzes, pick from the 20 EduGame Arena templates, and organize
              question sets in your browser without registration.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <Link to="/teacher/create" className={getButtonClasses('purple', 'lg')}>
              <PlusCircle className="h-5 w-5" />
              Create New Game
            </Link>
            <Link to="/teacher/quizzes" className={getButtonClasses('outline', 'lg')}>
              <FolderKanban className="h-5 w-5" />
              Quiz Library
            </Link>
          </div>
        </div>
      </section>

      {diagnostics.errorMessage ? (
        <StatusNotice
          tone="warning"
          title="Local Draft Storage Notice"
          description={diagnostics.errorMessage}
        />
      ) : (
        <StatusNotice
          tone="info"
          title="Browser-Local Draft Persistence Active"
          description="Your quizzes are saved in this browser's localStorage and persist across page refreshes. Cloud sync and live multiplayer hosting connect when Supabase is provisioned in Sprint 3."
        />
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card accent="purple" className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-[#4b5563]">
            Total Saved Quizzes
          </p>
          <p className="font-display text-3xl font-bold text-[#1e1b4b]">{quizzes.length}</p>
          <p className="text-xs text-[#4b5563]">Saved in this browser</p>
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
          <p className="text-xs text-[#4b5563]">Prepared for future hosting</p>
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
                questions, pick a game template, and save your draft locally.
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
                      <Badge tone={quiz.status === 'ready' ? 'success' : 'yellow'}>
                        {quiz.status === 'ready' ? 'Ready Draft' : 'Draft'}
                      </Badge>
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
                    <span className="text-xs font-semibold text-[#4b5563]">
                      Live launch unlocks in Sprint 3
                    </span>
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
