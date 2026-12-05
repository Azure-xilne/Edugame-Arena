import { Suspense, lazy } from 'react';
import { Compass, Layers, Rocket, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { GuestRoleCards } from '../../features/auth';
import { GameCatalogGrid } from '../../features/quizzes';
import { TeamBattleShowcase } from '../../features/teams';
import { GAME_REGISTRY } from '../../games';
import { getSupabaseConfigStatus } from '../../services/supabase';
import { useArenaPreferences } from '../../stores';

const DevSupabaseConnectionDiagnostic = import.meta.env.DEV
  ? lazy(() =>
      import('../../components/dev/SupabaseConnectionDiagnostic').then((mod) => ({
        default: mod.SupabaseConnectionDiagnostic,
      })),
    )
  : null;

const ROUTE_QUICK_LINKS = [
  { path: '/teacher', label: 'Teacher Hub' },
  { path: '/teacher/quizzes', label: 'Quiz Library' },
  { path: '/teacher/create', label: 'Quiz Creator' },
  { path: '/join', label: 'Join Room' },
  { path: '/room/EDU42A', label: 'Sample Room Shell' },
  { path: '/game/demo-session', label: 'Sample Game Shell' },
  { path: '/results/demo-session', label: 'Sample Results Shell' },
];

export function HomePage() {
  const supabaseStatus = getSupabaseConfigStatus();
  const { preferences, setPreferredGradeLevel } = useArenaPreferences();

  return (
    <div className="space-y-10">
      <section className="rounded-3xl border-2 border-[#e2ddf8] bg-white p-6 sm:p-10 shadow-[0_16px_36px_-12px_rgba(37,99,235,0.16)]">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="purple">
                <Rocket className="h-3.5 w-3.5" />
                Sprint 1 &middot; Foundation Ready
              </Badge>
              <Badge tone="yellow">20 Planned Mini-Games</Badge>
              <Badge tone="coral">Individual &amp; Team Battle</Badge>
            </div>

            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-[#1e1b4b] leading-tight">
              Turn Every Lesson Into a{' '}
              <span className="text-[#7c3aed]">Playful Classroom Arena</span>
            </h1>

            <p className="text-base sm:text-lg text-[#4b5563] leading-relaxed">
              EduGame Arena lets Guest Teachers launch live educational games in seconds while
              elementary, junior high, and senior high students join with a simple room code and
              nickname.
            </p>

            <div className="flex flex-wrap gap-3 pt-1">
              <Link to="/teacher" className={getButtonClasses('purple', 'lg')}>
                Host as Guest Teacher
              </Link>
              <Link to="/solo" className={getButtonClasses('blue', 'lg')}>
                Open Solo Assignment
              </Link>
              <Link to="/join" className={getButtonClasses('yellow', 'lg')}>
                Join with Room Code
              </Link>
            </div>
          </div>

          <Card accent="coral" className="w-full lg:max-w-sm space-y-4 bg-[#faf9ff]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#5b21b6]">
                Design &amp; Engine Baseline
              </span>
              <Zap className="h-4 w-4 text-[#ff6b6b]" />
            </div>
            <ul className="space-y-2.5 text-sm text-[#4b5563]">
              <li className="flex items-center justify-between">
                <span>Registered Game Modes</span>
                <strong className="text-[#1e1b4b]">{GAME_REGISTRY.length} / 20</strong>
              </li>
              <li className="flex items-center justify-between">
                <span>First Playable Target</span>
                <strong className="text-[#7c3aed]">Quick Quiz (Sprint 2)</strong>
              </li>
              <li className="flex items-center justify-between">
                <span>Grade Focus Preview</span>
                <select
                  aria-label="Preferred grade level"
                  value={preferences.preferredGradeLevel}
                  onChange={(e) =>
                    setPreferredGradeLevel(
                      e.target.value as 'elementary' | 'junior_high' | 'senior_high',
                    )
                  }
                  className="rounded-xl border border-[#e2ddf8] bg-white px-2.5 py-1 text-xs font-bold text-[#1e1b4b]"
                >
                  <option value="elementary">Elementary</option>
                  <option value="junior_high">Junior High</option>
                  <option value="senior_high">Senior High</option>
                </select>
              </li>
            </ul>
            <div className="flex gap-2 pt-1">
              <span className="h-3 flex-1 rounded-full bg-[#7c3aed]" title="Arena Purple" />
              <span className="h-3 flex-1 rounded-full bg-[#2563eb]" title="Arena Blue" />
              <span className="h-3 flex-1 rounded-full bg-[#facc15]" title="Arena Yellow" />
              <span className="h-3 flex-1 rounded-full bg-[#ff6b6b]" title="Arena Coral" />
            </div>
          </Card>
        </div>
      </section>

      <StatusNotice
        tone={supabaseStatus.isConfigured ? 'ready' : 'info'}
        title={
          supabaseStatus.isConfigured
            ? 'Supabase Client Configured'
            : 'Supabase Prepared (No Credentials Required in Sprint 1)'
        }
        description={supabaseStatus.message}
      />

      {import.meta.env.DEV && DevSupabaseConnectionDiagnostic ? (
        <Suspense fallback={null}>
          <DevSupabaseConnectionDiagnostic />
        </Suspense>
      ) : null}

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Compass className="h-5 w-5 text-[#7c3aed]" />
          <h2 className="text-2xl font-bold text-[#1e1b4b]">Two Frictionless Classroom Roles</h2>
        </div>
        <GuestRoleCards />
      </section>

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <Layers className="h-5 w-5 text-[#2563eb]" />
          <h2 className="text-2xl font-bold text-[#1e1b4b]">Competition Modes</h2>
        </div>
        <TeamBattleShowcase />
      </section>

      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <h2 className="text-2xl font-bold text-[#1e1b4b]">
              20-Game Educational Library Registry
            </h2>
            <p className="text-sm text-[#4b5563]">
              All 20 mini-game IDs are registered in Sprint 1 as <strong>Planned</strong>. Quick
              Quiz (#01) becomes playable in Sprint 2.
            </p>
          </div>
          <Badge tone="purple">{GAME_REGISTRY.length} Registered Modes</Badge>
        </div>
        <GameCatalogGrid />
      </section>

      <Card accent="blue" className="space-y-3">
        <h2 className="text-lg font-bold text-[#1e1b4b]">Sprint 1 Route Directory</h2>
        <p className="text-sm text-[#4b5563]">
          All 8 planned routes are registered and navigable as structured Sprint 1 shells:
        </p>
        <div className="flex flex-wrap gap-2">
          {ROUTE_QUICK_LINKS.map((route) => (
            <Link key={route.path} to={route.path} className={getButtonClasses('outline', 'sm')}>
              {route.label} ({route.path})
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}
