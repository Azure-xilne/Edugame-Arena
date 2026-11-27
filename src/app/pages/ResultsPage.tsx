import { Link, useParams } from 'react-router-dom';
import { Badge, StatusNotice, getButtonClasses } from '../../components/ui';
import { ResultsPodiumPlaceholder } from '../../features/results';

export function ResultsPage() {
  const { sessionId = 'demo-session' } = useParams<{ sessionId: string }>();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="coral">Route: /results/:sessionId &middot; Sprint 1 Shell</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Game Results</h1>
          <p className="text-sm text-[#4b5563]">
            Final leaderboard and accuracy breakdown placeholder for completed arena sessions.
          </p>
        </div>
        <Link to="/" className={getButtonClasses('purple', 'md')}>
          Return to Arena Home
        </Link>
      </div>

      <StatusNotice
        tone="info"
        title="Sprint 1 Results Placeholder"
        description="No synthetic scores or fake winners are generated in Sprint 1. Real session standings will render here once Quick Quiz sessions run."
      />

      <ResultsPodiumPlaceholder sessionId={sessionId} />
    </div>
  );
}
