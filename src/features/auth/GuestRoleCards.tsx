import { GraduationCap, ShieldCheck, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card, getButtonClasses } from '../../components/ui';

export function GuestRoleCards() {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <Card accent="purple" interactive className="flex flex-col justify-between gap-5">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Badge tone="purple">
              <GraduationCap className="h-3.5 w-3.5" />
              Guest Teacher
            </Badge>
            <span className="text-xs font-bold text-[#6d28d9]">Host &amp; Builder</span>
          </div>
          <h3 className="text-2xl font-bold text-[#1e1b4b]">Create &amp; Host Classroom Games</h3>
          <p className="text-sm leading-relaxed text-[#4b5563]">
            Build quizzes from educational templates, pick Individual or Team Battle mode, and
            launch a 6-character room code without an account wall.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to="/teacher" className={getButtonClasses('purple', 'md')}>
            Open Teacher Hub
          </Link>
          <Link to="/teacher/create" className={getButtonClasses('outline', 'md')}>
            Create Quiz Shell
          </Link>
        </div>
      </Card>

      <Card accent="blue" interactive className="flex flex-col justify-between gap-5">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Badge tone="blue">
              <Users className="h-3.5 w-3.5" />
              Guest Player
            </Badge>
            <span className="text-xs font-bold text-[#1d4ed8]">No Registration</span>
          </div>
          <h3 className="text-2xl font-bold text-[#1e1b4b]">Join with Room Code &amp; Nickname</h3>
          <p className="text-sm leading-relaxed text-[#4b5563]">
            Elementary, junior high, and senior high students jump straight into a classroom lobby
            using a 6-character code and nickname.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            <Link to="/solo" className={getButtonClasses('purple', 'md')}>
              Open Assignment (8-Char Code)
            </Link>
            <Link to="/join" className={getButtonClasses('blue', 'md')}>
              Go to Join Screen
            </Link>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4b5563]">
            <ShieldCheck className="h-4 w-4 text-[#2563eb]" />
            Self-paced solo or live room play
          </span>
        </div>
      </Card>
    </div>
  );
}
