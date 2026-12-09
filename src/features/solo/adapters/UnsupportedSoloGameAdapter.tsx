import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, Card, StatusNotice, getButtonClasses } from '../../../components/ui';
import { getGameById } from '../../../games';
import type { SoloGameAdapterProps } from './types';

export function UnsupportedSoloGameAdapter({ attempt, onRefreshState }: SoloGameAdapterProps) {
  const game = attempt.gameMode ? getGameById(attempt.gameMode) : undefined;
  const gameTitle = game?.name ?? attempt.gameMode ?? 'Unknown Game';

  return (
    <Card accent="coral" className="mx-auto max-w-2xl space-y-4">
      <StatusNotice
        tone="warning"
        title={`${gameTitle} Solo Adapter Not Implemented Yet`}
        description="This game mode is registered in the catalog, but its interactive Solo gameplay adapter is not yet available in this build."
        action={
          <Button variant="outline" size="sm" onClick={onRefreshState}>
            <RefreshCw className="h-3.5 w-3.5" />
            Sync State
          </Button>
        }
      />
      <Link to="/solo" className={getButtonClasses('purple', 'md')}>
        Back to Solo Entry
      </Link>
    </Card>
  );
}
