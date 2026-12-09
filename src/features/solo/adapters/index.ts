import type { GameMode } from '../../../game-engine/contracts';
import { getGameById, isRegisteredGameMode } from '../../../games';
import { QuickQuizSoloAdapter } from './QuickQuizSoloAdapter';
import { TrueFalseSoloAdapter } from './TrueFalseSoloAdapter';
import { UnsupportedSoloGameAdapter } from './UnsupportedSoloGameAdapter';
import type { SoloGameAdapterEntry } from './types';

export const SOLO_GAME_ADAPTERS: Readonly<Partial<Record<GameMode, SoloGameAdapterEntry>>> = {
  'quick-quiz': {
    gameMode: 'quick-quiz',
    label: 'Quick Quiz',
    isSupported: true,
    Component: QuickQuizSoloAdapter,
  },
  'true-false': {
    gameMode: 'true-false',
    label: 'True or False',
    isSupported: true,
    Component: TrueFalseSoloAdapter,
  },
};

export function hasSoloGameAdapter(gameMode: GameMode): boolean {
  return Boolean(SOLO_GAME_ADAPTERS[gameMode]?.isSupported);
}

export function resolveSoloGameAdapter(gameMode?: unknown): SoloGameAdapterEntry {
  if (gameMode === undefined || gameMode === null || gameMode === '') {
    return SOLO_GAME_ADAPTERS['quick-quiz']!;
  }

  if (isRegisteredGameMode(gameMode)) {
    const entry = SOLO_GAME_ADAPTERS[gameMode];
    if (entry) {
      return entry;
    }
    return {
      gameMode,
      label: getGameById(gameMode)?.name ?? gameMode,
      isSupported: false,
      Component: UnsupportedSoloGameAdapter,
    };
  }

  return {
    gameMode: 'quick-quiz',
    label: 'Unsupported Game Mode',
    isSupported: false,
    Component: UnsupportedSoloGameAdapter,
  };
}

export * from './types';
export * from './QuickQuizSoloAdapter';
export * from './trueFalseHelpers';
export * from './TrueFalseSoloAdapter';
export * from './UnsupportedSoloGameAdapter';
