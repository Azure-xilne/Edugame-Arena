import { Swords, User } from 'lucide-react';
import { Badge, Card } from '../../components/ui';

const TEAM_LANES = [
  { name: 'Purple Rockets', swatch: 'bg-[#7c3aed]', border: 'border-[#ddd6fe]' },
  { name: 'Blue Comets', swatch: 'bg-[#2563eb]', border: 'border-[#bfdbfe]' },
  { name: 'Yellow Sparks', swatch: 'bg-[#facc15]', border: 'border-[#fde047]' },
  { name: 'Coral Blazers', swatch: 'bg-[#ff6b6b]', border: 'border-[#fecdd3]' },
];

export function TeamBattleShowcase() {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <Card accent="yellow" className="space-y-3">
        <div className="flex items-center justify-between">
          <Badge tone="yellow">
            <User className="h-3.5 w-3.5" />
            Individual Mode
          </Badge>
          <span className="text-xs font-bold text-[#4b5563]">Solo Leaderboard</span>
        </div>
        <h3 className="text-xl font-bold text-[#1e1b4b]">Every Student Competes Directly</h3>
        <p className="text-sm text-[#4b5563]">
          Rewards accuracy, response speed, and answer streaks with personal score multipliers and
          live classroom podium standings.
        </p>
      </Card>

      <Card accent="coral" className="space-y-3">
        <div className="flex items-center justify-between">
          <Badge tone="coral">
            <Swords className="h-3.5 w-3.5" />
            Team Battle Mode
          </Badge>
          <span className="text-xs font-bold text-[#4b5563]">Up to 4 Teams</span>
        </div>
        <h3 className="text-xl font-bold text-[#1e1b4b]">Squad Collaboration in Class</h3>
        <div className="grid grid-cols-2 gap-2 pt-1">
          {TEAM_LANES.map((team) => (
            <div
              key={team.name}
              className={`flex items-center gap-2 rounded-xl border bg-[#faf9ff] px-3 py-2 ${team.border}`}
            >
              <span className={`h-3 w-3 rounded-full ${team.swatch}`} aria-hidden="true" />
              <span className="text-xs font-bold text-[#1e1b4b]">{team.name}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
