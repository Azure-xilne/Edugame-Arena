import type { CompetitionMode, GameImplementationStatus, GameMode } from '../game-engine/contracts';

export type GameCategory =
  | 'Quiz & Trivia'
  | 'Language & Words'
  | 'Math & Logic'
  | 'Visual & Memory'
  | 'Arcade & Cooperative';

export interface GameRegistryEntry {
  order: number;
  id: GameMode;
  name: string;
  shortDescription: string;
  category: GameCategory;
  status: GameImplementationStatus;
  supportedCompetitionModes: CompetitionMode[];
  recommendedGradeBand: string;
  accentColor: 'purple' | 'blue' | 'yellow' | 'coral';
  targetMilestone: string;
}

export const GAME_STATUS_LABELS: Record<GameImplementationStatus, string> = {
  planned: 'Planned',
  prototype: 'Prototype',
  playable: 'Playable',
};

/**
 * Authoritative registry of all 20 EduGame Arena mini-games.
 * Quick Quiz (01) is the first target playable game for Sprint 2; all 20 remain
 * accurately marked as `planned` in Sprint 1 until gameplay implementations exist.
 */
export const GAME_REGISTRY: readonly GameRegistryEntry[] = [
  {
    order: 1,
    id: 'quick-quiz',
    name: 'Quick Quiz',
    shortDescription: 'Fast-paced 4-option classroom quiz with speed and streak bonuses.',
    category: 'Quiz & Trivia',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'purple',
    targetMilestone: 'Sprint 2 (First Playable Game)',
  },
  {
    order: 2,
    id: 'true-false',
    name: 'True or False',
    shortDescription: 'Rapid two-choice fact checks designed for quick warm-ups.',
    category: 'Quiz & Trivia',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'blue',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 3,
    id: 'word-scramble',
    name: 'Word Scramble',
    shortDescription: 'Unscramble mixed-up vocabulary letters before the timer runs out.',
    category: 'Language & Words',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Junior High',
    accentColor: 'yellow',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 4,
    id: 'fill-the-gap',
    name: 'Fill the Gap',
    shortDescription: 'Complete key sentences or formulas with the missing term.',
    category: 'Language & Words',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'coral',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 5,
    id: 'picture-quiz',
    name: 'Picture Quiz',
    shortDescription: 'Identify diagrams, landmarks, lab equipment, or historical photos.',
    category: 'Visual & Memory',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'purple',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 6,
    id: 'number-sequence',
    name: 'Number Sequence',
    shortDescription: 'Spot the mathematical pattern and predict the next number.',
    category: 'Math & Logic',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'blue',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 7,
    id: 'memory-match',
    name: 'Memory Match',
    shortDescription: 'Flip cards to pair concepts, definitions, or equations.',
    category: 'Visual & Memory',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Junior High',
    accentColor: 'yellow',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 8,
    id: 'match-it',
    name: 'Match It',
    shortDescription: 'Connect pairs across two columns under timed pressure.',
    category: 'Visual & Memory',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'coral',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 9,
    id: 'logic-challenge',
    name: 'Logic Challenge',
    shortDescription: 'Multi-step deductive puzzles for analytical classroom challenges.',
    category: 'Math & Logic',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Junior High - Senior High',
    accentColor: 'purple',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 10,
    id: 'word-search',
    name: 'Word Search',
    shortDescription: 'Spot hidden subject terms inside a timed letter grid.',
    category: 'Language & Words',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Junior High',
    accentColor: 'blue',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 11,
    id: 'fastest-finger',
    name: 'Fastest Finger',
    shortDescription: 'Buzzer-style reaction round rewarding the first accurate responder.',
    category: 'Arcade & Cooperative',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'yellow',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 12,
    id: 'math-rush',
    name: 'Math Rush',
    shortDescription: 'High-tempo arithmetic and algebra sprint with combo multipliers.',
    category: 'Math & Logic',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'coral',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 13,
    id: 'survival-quiz',
    name: 'Survival Quiz',
    shortDescription: 'Elimination-style arena where accuracy keeps players in the round.',
    category: 'Arcade & Cooperative',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Junior High - Senior High',
    accentColor: 'purple',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 14,
    id: 'quiz-racing',
    name: 'Quiz Racing',
    shortDescription: 'Correct answers boost team or individual racers toward the finish line.',
    category: 'Arcade & Cooperative',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'blue',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 15,
    id: 'boss-battle',
    name: 'Boss Battle',
    shortDescription: 'Class unites or competes in teams to defeat a themed boss via accuracy.',
    category: 'Arcade & Cooperative',
    status: 'planned',
    supportedCompetitionModes: ['team_battle', 'individual'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'coral',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 16,
    id: 'put-in-order',
    name: 'Put in Order',
    shortDescription: 'Arrange historical timelines, steps, or numbers in proper sequence.',
    category: 'Math & Logic',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'yellow',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 17,
    id: 'map-challenge',
    name: 'Map Challenge',
    shortDescription: 'Locate regions, capitals, and geography landmarks interactively.',
    category: 'Visual & Memory',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Elementary - Senior High',
    accentColor: 'blue',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 18,
    id: 'draw-and-guess',
    name: 'Draw and Guess',
    shortDescription: 'Sketch educational concepts while classmates race to identify them.',
    category: 'Arcade & Cooperative',
    status: 'planned',
    supportedCompetitionModes: ['team_battle', 'individual'],
    recommendedGradeBand: 'Elementary - Junior High',
    accentColor: 'coral',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 19,
    id: 'word-association',
    name: 'Word Association',
    shortDescription: 'Link related vocabulary clues and thematic concepts rapidly.',
    category: 'Language & Words',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Junior High - Senior High',
    accentColor: 'purple',
    targetMilestone: 'Post-V1 Expansion',
  },
  {
    order: 20,
    id: 'mystery-challenge',
    name: 'Mystery Challenge',
    shortDescription: 'Progressive clue reveal where earlier solves earn higher points.',
    category: 'Quiz & Trivia',
    status: 'planned',
    supportedCompetitionModes: ['individual', 'team_battle'],
    recommendedGradeBand: 'Junior High - Senior High',
    accentColor: 'yellow',
    targetMilestone: 'Post-V1 Expansion',
  },
];

export function getGameById(id: GameMode): GameRegistryEntry | undefined {
  return GAME_REGISTRY.find((game) => game.id === id);
}

export function getGamesByStatus(status: GameImplementationStatus): GameRegistryEntry[] {
  return GAME_REGISTRY.filter((game) => game.status === status);
}
