import { Trophy } from 'lucide-react';
import { Badge, Card } from '../../components/ui';

export function ResultsPodiumPlaceholder({ sessionId }: { sessionId: string }) {
  return (
    <Card accent="yellow" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xl font-bold text-[#1e1b4b] flex items-center gap-2">
          <Trophy className="h-5 w-5 text-[#ca8a04]" />
          Session Results &amp; Podium
        </h3>
        <Badge tone="yellow">Target: Sprint 2 / Sprint 4</Badge>
      </div>
      <p className="text-sm text-[#4b5563]">
        Session <span className="font-mono font-bold text-[#1e1b4b]">{sessionId}</span> will display
        individual standings, team totals, accuracy rates, and average response times once Quick
        Quiz gameplay and session persistence are implemented.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {[1, 2, 3].map((rank) => (
          <div
            key={rank}
            className="rounded-2xl border-2 border-dashed border-[#e2ddf8] bg-[#f8f7ff] p-4 text-center"
          >
            <p className="font-display text-lg font-bold text-[#5b21b6]">#{rank} Place</p>
            <p className="mt-1 text-xs text-[#4b5563]">Awaiting real session results</p>
          </div>
        ))}
      </div>
    </Card>
  );
}
