import { ArrowLeft, Gamepad2, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, StatusNotice, getButtonClasses } from '../../components/ui';
import { JoinRoomPreviewForm } from '../../features/rooms';

export function JoinRoomPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Badge tone="blue">
            <Gamepad2 className="h-3.5 w-3.5" />
            Guest Player Join
          </Badge>
          <h1 className="mt-2 text-3xl font-bold text-[#1e1b4b]">Join Classroom Arena</h1>
          <p className="text-sm text-[#4b5563]">
            Enter the 6-character room code shared by your teacher and pick a classroom nickname.
          </p>
        </div>
        <Link to="/" className={getButtonClasses('outline', 'sm')}>
          <ArrowLeft className="h-4 w-4" />
          Back Home
        </Link>
      </div>

      <StatusNotice
        tone="info"
        title="Input Validation Active — Multiplayer Connects in Sprint 3"
        description="Room code formatting and nickname rules are validated immediately. Live room lookup and real-time lobby joining require Supabase Anonymous Auth and Realtime in Sprint 3."
      />

      <JoinRoomPreviewForm />

      <Card accent="purple" className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#7c3aed]" aria-hidden="true" />
        <div className="space-y-1 text-xs text-[#4b5563]">
          <p className="font-bold text-[#1e1b4b]">No Student Account Required</p>
          <p>
            EduGame Arena is designed for elementary, junior high, and senior high classrooms.
            Students join live multiplayer rooms with a 6-character code, or use{' '}
            <Link to="/solo" className="font-bold text-[#7c3aed] underline">
              Solo Assignments
            </Link>{' '}
            for 8-character self-paced assignment codes.
          </p>
        </div>
      </Card>
    </div>
  );
}
