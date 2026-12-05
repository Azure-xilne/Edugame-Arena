import type { ReactNode } from 'react';
import { Gamepad2, Sparkles } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { Badge } from '../../components/ui';
import { getSupabaseConfigStatus } from '../../services/supabase';
import { cn } from '../../utils/cn';

const NAV_LINKS = [
  { to: '/', label: 'Arena Home', end: true },
  { to: '/teacher', label: 'Teacher Hub', end: true },
  { to: '/teacher/quizzes', label: 'Quizzes', end: true },
  { to: '/teacher/assignments', label: 'Assignments', end: false },
  { to: '/teacher/create', label: 'Create', end: true },
  { to: '/solo', label: 'Solo Play', end: false },
  { to: '/join', label: 'Join Room', end: true },
];

export function AppShell({ children }: { children: ReactNode }) {
  const supabaseStatus = getSupabaseConfigStatus();

  return (
    <div className="min-h-screen flex flex-col arena-grid-bg text-[#1e1b4b]">
      <header className="sticky top-0 z-30 border-b-2 border-[#e2ddf8] bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5 group">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#7c3aed] text-white shadow-[0_3px_0_#4c1d95] transition-transform group-hover:scale-105">
              <Gamepad2 className="h-5 w-5" />
            </span>
            <div>
              <span className="font-display text-xl font-bold tracking-tight text-[#1e1b4b]">
                EduGame <span className="text-[#7c3aed]">Arena</span>
              </span>
              <p className="text-[11px] font-semibold text-[#4b5563] leading-none">
                Classroom Multiplayer &middot; Sprint 1 Foundation
              </p>
            </div>
          </Link>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1.5">
            {NAV_LINKS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cn(
                    'rounded-xl px-3 py-1.5 text-sm font-bold transition-colors',
                    isActive
                      ? 'bg-[#ede9fe] text-[#5b21b6]'
                      : 'text-[#4b5563] hover:bg-[#f3f1ff] hover:text-[#1e1b4b]',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <Badge tone={supabaseStatus.isConfigured ? 'success' : 'yellow'}>
              <Sparkles className="h-3 w-3" />
              {supabaseStatus.isConfigured ? 'Supabase Configured' : 'Local Foundation Mode'}
            </Badge>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">{children}</main>

      <footer className="border-t-2 border-[#e2ddf8] bg-white/80">
        <div className="mx-auto flex max-w-6xl flex-col sm:flex-row items-center justify-between gap-2 px-4 py-4 sm:px-6 text-xs font-medium text-[#4b5563]">
          <p>
            EduGame Arena V1 &middot; Built for Elementary, Junior High &amp; Senior High Classrooms
          </p>
          <p>
            Sprint 1 Foundation &middot; 20 Planned Mini-Games &middot; First Playable Target: Quick
            Quiz
          </p>
        </div>
      </footer>
    </div>
  );
}
