import type { GameMode, QuestionType } from '../game-engine/contracts';
import { GAME_REGISTRY } from './registry';

export type AnswerPayloadKind =
  | 'option_uuid'
  | 'text'
  | 'sequence_value'
  | 'matching_pairs'
  | 'ordered_ids'
  | 'grid_words'
  | 'map_region';

export interface GameCapabilitySpec {
  readonly id: GameMode;
  readonly supportsSoloPlay: boolean;
  readonly requiresMultiplayer: boolean;
  /**
   * True only when both the frontend adapter AND backend Migration/Edge Contracts
   * support end-to-end Solo Assignment creation and gameplay.
   */
  readonly isSoloAssignmentEnabled: boolean;
  /** True when the modular frontend Solo adapter UI exists and is unit-tested. */
  readonly isSoloAdapterImplemented: boolean;
  readonly isLivePlayableNow: boolean;
  readonly allowedQuestionTypes: readonly QuestionType[];
  readonly answerPayloadKind: AnswerPayloadKind;
  readonly defaultTimeLimitSeconds: number;
  readonly supportsShuffleOptions: boolean;
}

export const GAME_CAPABILITIES: Readonly<Record<GameMode, GameCapabilitySpec>> = {
  'quick-quiz': {
    id: 'quick-quiz',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: true,
    isSoloAdapterImplemented: true,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'true-false': {
    id: 'true-false',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    // Enabled alongside Migration 12 (quick-quiz + true-false Solo V1 adapters).
    isSoloAssignmentEnabled: true,
    isSoloAdapterImplemented: true,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 15,
    supportsShuffleOptions: false,
  },
  'word-scramble': {
    id: 'word-scramble',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['short_answer'],
    answerPayloadKind: 'text',
    defaultTimeLimitSeconds: 30,
    supportsShuffleOptions: false,
  },
  'fill-the-gap': {
    id: 'fill-the-gap',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['short_answer', 'multiple_choice'],
    answerPayloadKind: 'text',
    defaultTimeLimitSeconds: 25,
    supportsShuffleOptions: true,
  },
  'picture-quiz': {
    id: 'picture-quiz',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'number-sequence': {
    id: 'number-sequence',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['sequence', 'multiple_choice'],
    answerPayloadKind: 'sequence_value',
    defaultTimeLimitSeconds: 25,
    supportsShuffleOptions: true,
  },
  'memory-match': {
    id: 'memory-match',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['matching'],
    answerPayloadKind: 'matching_pairs',
    defaultTimeLimitSeconds: 60,
    supportsShuffleOptions: false,
  },
  'match-it': {
    id: 'match-it',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['matching'],
    answerPayloadKind: 'matching_pairs',
    defaultTimeLimitSeconds: 45,
    supportsShuffleOptions: false,
  },
  'logic-challenge': {
    id: 'logic-challenge',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'short_answer'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 45,
    supportsShuffleOptions: true,
  },
  'word-search': {
    id: 'word-search',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['short_answer'],
    answerPayloadKind: 'grid_words',
    defaultTimeLimitSeconds: 90,
    supportsShuffleOptions: false,
  },
  'fastest-finger': {
    id: 'fastest-finger',
    supportsSoloPlay: false,
    requiresMultiplayer: true,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 15,
    supportsShuffleOptions: true,
  },
  'math-rush': {
    id: 'math-rush',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'short_answer'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 15,
    supportsShuffleOptions: true,
  },
  'survival-quiz': {
    id: 'survival-quiz',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'quiz-racing': {
    id: 'quiz-racing',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'boss-battle': {
    id: 'boss-battle',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'true_false'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'put-in-order': {
    id: 'put-in-order',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['ordering'],
    answerPayloadKind: 'ordered_ids',
    defaultTimeLimitSeconds: 30,
    supportsShuffleOptions: false,
  },
  'map-challenge': {
    id: 'map-challenge',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice'],
    answerPayloadKind: 'map_region',
    defaultTimeLimitSeconds: 25,
    supportsShuffleOptions: false,
  },
  'draw-and-guess': {
    id: 'draw-and-guess',
    supportsSoloPlay: false,
    requiresMultiplayer: true,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['short_answer'],
    answerPayloadKind: 'text',
    defaultTimeLimitSeconds: 60,
    supportsShuffleOptions: false,
  },
  'word-association': {
    id: 'word-association',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['short_answer', 'multiple_choice'],
    answerPayloadKind: 'text',
    defaultTimeLimitSeconds: 20,
    supportsShuffleOptions: true,
  },
  'mystery-challenge': {
    id: 'mystery-challenge',
    supportsSoloPlay: true,
    requiresMultiplayer: false,
    isSoloAssignmentEnabled: false,
    isSoloAdapterImplemented: false,
    isLivePlayableNow: false,
    allowedQuestionTypes: ['multiple_choice', 'short_answer'],
    answerPayloadKind: 'option_uuid',
    defaultTimeLimitSeconds: 30,
    supportsShuffleOptions: true,
  },
};

export function isRegisteredGameMode(value: unknown): value is GameMode {
  return (
    typeof value === 'string' && Object.prototype.hasOwnProperty.call(GAME_CAPABILITIES, value)
  );
}

export function getGameCapability(gameMode: GameMode): GameCapabilitySpec {
  return GAME_CAPABILITIES[gameMode];
}

export function listAllGameCapabilities(): GameCapabilitySpec[] {
  return GAME_REGISTRY.map((entry) => GAME_CAPABILITIES[entry.id]);
}

export function isGameModeSoloAssignmentEnabled(gameMode: GameMode): boolean {
  return GAME_CAPABILITIES[gameMode].isSoloAssignmentEnabled;
}

export function getAllowedQuestionTypesForGameMode(gameMode: GameMode): readonly QuestionType[] {
  return GAME_CAPABILITIES[gameMode].allowedQuestionTypes;
}

export function validateQuestionTypesForGameMode(
  gameMode: GameMode,
  questionTypes: readonly QuestionType[],
): {
  valid: boolean;
  allowedTypes: readonly QuestionType[];
  incompatibleTypes: QuestionType[];
} {
  const allowedTypes = GAME_CAPABILITIES[gameMode].allowedQuestionTypes;
  const incompatibleTypes = Array.from(
    new Set(questionTypes.filter((qt) => !allowedTypes.includes(qt))),
  );
  return {
    valid: incompatibleTypes.length === 0,
    allowedTypes,
    incompatibleTypes,
  };
}
