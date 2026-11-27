import { Link, useParams } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { PlayerRosterPlaceholder } from '../../features/players';
import { RoomStatusOverview } from '../../features/rooms';
import { getRealtimeReadiness } from '../../services/realtime';
import { formatRoomCodeDisplay, normalizeRoomCode } from '../../utils/roomCode';

export function RoomLobbyPage() {
  const { roomCode = '' } = useParams<{ roomCode: string }>();
  const normalizedCode = normalizeRoomCode(roomCode) || 'DEMO01';
  const realtime = getRealtimeReadiness();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Badge tone="purple">Route: /room/:roomCode &middot; Sprint 1 Shell</Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">
            Room Lobby: {formatRoomCodeDisplay(normalizedCode)}
          </h1>
          <p className="text-sm text-[#4b5563]">
            Realtime channel topic prepared:{' '}
            <code className="font-mono font-bold text-[#5b21b6]">room:{normalizedCode}</code>
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to="/game/demo-session" className={getButtonClasses('yellow', 'md')}>
            Preview Game Shell
          </Link>
          <Link to="/join" className={getButtonClasses('outline', 'md')}>
            Back to Join
          </Link>
        </div>
      </div>

      <StatusNotice
        tone="info"
        title={`Realtime Status: ${realtime.mode === 'unconfigured' ? 'Waiting for Supabase Config' : 'Ready for Sprint 3 Subscription'}`}
        description={realtime.notes}
      />

      <RoomStatusOverview currentStatus="waiting" />

      <div className="grid gap-5 md:grid-cols-2">
        <PlayerRosterPlaceholder roomCode={formatRoomCodeDisplay(normalizedCode)} />
        <Card accent="coral" className="space-y-3">
          <h3 className="text-lg font-bold text-[#1e1b4b]">Lobby Controls (Sprint 3)</h3>
          <p className="text-sm text-[#4b5563]">
            Host controls for locking the room, assigning Team Battle squads, and launching Quick
            Quiz will connect here in Sprint 3.
          </p>
        </Card>
      </div>
    </div>
  );
}
