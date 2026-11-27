import { Badge, Card } from '../../components/ui';
import { mapRoomStatusToEnginePhase } from '../../game-engine/core';
import type { RoomStatus } from '../../game-engine/contracts';

const ROOM_LIFECYCLE: Array<{ status: RoomStatus; summary: string }> = [
  { status: 'waiting', summary: 'Players join with room code & pick teams' },
  { status: 'starting', summary: '3-2-1 classroom countdown before Question 1' },
  { status: 'in_progress', summary: 'Question active with synchronized UTC timer' },
  { status: 'between_questions', summary: 'Answer reveal & live standings update' },
  { status: 'completed', summary: 'Final podium & teacher summary ready' },
];

export function RoomStatusOverview({ currentStatus = 'waiting' }: { currentStatus?: RoomStatus }) {
  return (
    <Card accent="purple" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-bold text-[#1e1b4b]">Room &amp; Engine State Contract</h3>
        <Badge tone="purple">Phase: {mapRoomStatusToEnginePhase(currentStatus)}</Badge>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-5">
        {ROOM_LIFECYCLE.map((step) => {
          const isCurrent = step.status === currentStatus;
          return (
            <div
              key={step.status}
              className={
                isCurrent
                  ? 'rounded-2xl border-2 border-[#7c3aed] bg-[#f5f3ff] p-3'
                  : 'rounded-2xl border border-[#e2ddf8] bg-[#faf9ff] p-3'
              }
            >
              <p className="text-xs font-extrabold uppercase tracking-wide text-[#5b21b6]">
                {step.status.replace('_', ' ')}
              </p>
              <p className="mt-1 text-xs text-[#4b5563]">{step.summary}</p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
