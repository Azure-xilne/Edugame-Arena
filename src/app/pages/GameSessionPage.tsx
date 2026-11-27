import { Link, useParams } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { calculateQuestionScore } from '../../game-engine/scoring';
import { computeQuestionTimerState } from '../../game-engine/timer';
import { formatScore, formatSeconds } from '../../utils/format';

export function GameSessionPage() {
  const { sessionId = 'demo-session' } = useParams<{ sessionId: string }>();

  const sampleTimer = computeQuestionTimerState(undefined, 20);
  const sampleScore = calculateQuestionScore({
    isCorrect: true,
    basePoints: 1000,
    timeLimitMs: 20_000,
    responseTimeMs: 4_000,
    currentStreak: 2,
    enableSpeedBonus: true,
    enableStreakBonus: true,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="yellow">Route: /game/:sessionId &middot; Sprint 1 Shell</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Active Game Session Shell</h1>
          <p className="text-sm text-[#4b5563]">
            Session ID: <code className="font-mono font-bold text-[#1e1b4b]">{sessionId}</code>
          </p>
        </div>
        <Link to={`/results/${sessionId}`} className={getButtonClasses('coral', 'md')}>
          Preview Results Shell
        </Link>
      </div>

      <StatusNotice
        tone="warning"
        title="Quick Quiz Gameplay Implements in Sprint 2"
        description="Game engine contracts, deterministic scoring, and timer helpers exist in Sprint 1; interactive gameplay UI and live session state arrive in Sprint 2–4."
      />

      <div className="grid gap-5 md:grid-cols-2">
        <Card accent="purple" className="space-y-2">
          <h2 className="text-lg font-bold text-[#1e1b4b]">Engine Timer Helper Verified</h2>
          <p className="text-sm text-[#4b5563]">
            Default 20-second question duration computes{' '}
            <strong>{formatSeconds(sampleTimer.remainingMs / 1000)}</strong> remaining cleanly
            without side effects.
          </p>
        </Card>
        <Card accent="blue" className="space-y-2">
          <h2 className="text-lg font-bold text-[#1e1b4b]">Engine Scoring Helper Verified</h2>
          <p className="text-sm text-[#4b5563]">
            Pure scoring example (1000 base, 4s response, streak 2):{' '}
            <strong>{formatScore(sampleScore.totalPointsAwarded)} pts</strong> (next streak:{' '}
            {sampleScore.nextStreak}).
          </p>
        </Card>
      </div>
    </div>
  );
}
