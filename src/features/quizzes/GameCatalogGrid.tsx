import { useState } from 'react';
import { Check, Lock, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, getButtonClasses } from '../../components/ui';
import {
  GAME_REGISTRY,
  GAME_STATUS_LABELS,
  type GameCategory,
  type GameRegistryEntry,
} from '../../games';
import type { GameMode } from '../../game-engine/contracts';
import { cn } from '../../utils/cn';

const CATEGORIES: Array<'All' | GameCategory> = [
  'All',
  'Quiz & Trivia',
  'Language & Words',
  'Math & Logic',
  'Visual & Memory',
  'Arcade & Cooperative',
];

function getStatusBadgeTone(status: GameRegistryEntry['status']) {
  switch (status) {
    case 'playable':
      return 'success' as const;
    case 'prototype':
      return 'yellow' as const;
    case 'planned':
      return 'neutral' as const;
  }
}

export interface GameCatalogGridProps {
  selectedGameMode?: GameMode;
  onSelectTemplate?: (gameMode: GameMode) => void;
  showTemplateActions?: boolean;
}

export function GameCatalogGrid({
  selectedGameMode,
  onSelectTemplate,
  showTemplateActions = true,
}: GameCatalogGridProps) {
  const [selectedCategory, setSelectedCategory] = useState<'All' | GameCategory>('All');

  const filteredGames =
    selectedCategory === 'All'
      ? GAME_REGISTRY
      : GAME_REGISTRY.filter((game) => game.category === selectedCategory);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Game categories">
        {CATEGORIES.map((category) => {
          const isActive = selectedCategory === category;
          return (
            <button
              key={category}
              type="button"
              onClick={() => setSelectedCategory(category)}
              className={cn(
                'rounded-full border-2 px-3.5 py-1.5 text-xs sm:text-sm font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#7c3aed]/25',
                isActive
                  ? 'bg-[#7c3aed] text-white border-[#5b21b6]'
                  : 'bg-white text-[#4b5563] border-[#e2ddf8] hover:border-[#7c3aed] hover:text-[#1e1b4b]',
              )}
            >
              {category}
            </button>
          );
        })}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {filteredGames.map((game) => {
          const isSelected = selectedGameMode === game.id;
          const isPlayable = game.status === 'playable';

          return (
            <Card
              key={game.id}
              accent={game.accentColor}
              interactive
              className={cn(
                'flex flex-col gap-3 p-4',
                isSelected && 'ring-4 ring-[#7c3aed]/25 border-[#7c3aed]',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-xs font-bold uppercase tracking-wider text-[#4b5563]">
                  #{game.order.toString().padStart(2, '0')} &middot; {game.id}
                </span>
                <Badge tone={getStatusBadgeTone(game.status)}>
                  {isPlayable ? GAME_STATUS_LABELS[game.status] : 'Planned · Coming Soon'}
                </Badge>
              </div>

              <div className="space-y-1">
                <h3 className="text-lg font-bold text-[#1e1b4b] flex items-center gap-1.5">
                  {game.name}
                  {game.id === 'quick-quiz' ? (
                    <Sparkles className="h-4 w-4 text-[#7c3aed]" aria-label="First V1 target" />
                  ) : null}
                </h3>
                <p className="text-xs leading-relaxed text-[#4b5563]">{game.shortDescription}</p>
              </div>

              <div className="mt-auto space-y-2.5 pt-2 border-t border-[#f3f1ff]">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[#4b5563]">
                  <span>{game.category}</span>
                  <span>{game.targetMilestone}</span>
                </div>

                {showTemplateActions ? (
                  <div className="flex items-center gap-2">
                    {onSelectTemplate ? (
                      <Button
                        size="sm"
                        variant={isSelected ? 'purple' : 'outline'}
                        className="w-full"
                        onClick={() => onSelectTemplate(game.id)}
                      >
                        {isSelected ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            Selected
                          </>
                        ) : (
                          'Select Template'
                        )}
                      </Button>
                    ) : (
                      <Link
                        to={`/teacher/create?template=${game.id}`}
                        className={getButtonClasses('outline', 'sm', 'w-full')}
                      >
                        Use in Quiz Draft
                      </Link>
                    )}

                    {!isPlayable ? (
                      <span
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 border-[#e2ddf8] bg-[#faf9ff] text-[#4b5563]"
                        title="Live gameplay launch disabled until implemented"
                        aria-label="Live gameplay not yet implemented"
                      >
                        <Lock className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
