import { Users } from 'lucide-react';
import { Badge, Card } from '../../components/ui';

export function PlayerRosterPlaceholder({ roomCode }: { roomCode: string }) {
  return (
    <Card accent="blue" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-bold text-[#1e1b4b] flex items-center gap-2">
          <Users className="h-5 w-5 text-[#2563eb]" />
          Player Roster
        </h3>
        <Badge tone="neutral">Waiting for Sprint 3 Realtime</Badge>
      </div>
      <p className="text-sm text-[#4b5563]">
        Room <span className="font-bold text-[#1e1b4b]">{roomCode}</span> will display live
        connected students here via Supabase Realtime Presence once backend room synchronization is
        provisioned in Sprint 3.
      </p>
      <div className="rounded-2xl border-2 border-dashed border-[#e2ddf8] bg-[#f8f7ff] p-4 text-center text-xs font-semibold text-[#4b5563]">
        0 connected players (no mock players injected in Sprint 1)
      </div>
    </Card>
  );
}
