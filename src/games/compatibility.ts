import type { CompetitionMode, GameMode, QuestionType } from '../game-engine/contracts';
import { getGameById, type GameRegistryEntry } from './registry';

export interface GameTemplateCompatibility {
  game: GameRegistryEntry;
  isPlayableNow: boolean;
  isLaunchable: boolean;
  recommendedQuestionTypes: QuestionType[];
  isCompatibleWithV1QuestionSet: boolean;
  compatibilityNote: string;
}

const MODE_RECOMMENDED_QUESTIONS: Record<GameMode, QuestionType[]> = {
  'quick-quiz': ['multiple_choice', 'true_false'],
  'true-false': ['true_false'],
  'word-scramble': ['short_answer'],
  'fill-the-gap': ['short_answer', 'multiple_choice'],
  'picture-quiz': ['multiple_choice'],
  'number-sequence': ['sequence', 'multiple_choice'],
  'memory-match': ['matching'],
  'match-it': ['matching'],
  'logic-challenge': ['multiple_choice', 'short_answer'],
  'word-search': ['short_answer'],
  'fastest-finger': ['multiple_choice', 'true_false'],
  'math-rush': ['multiple_choice', 'short_answer'],
  'survival-quiz': ['multiple_choice', 'true_false'],
  'quiz-racing': ['multiple_choice', 'true_false'],
  'boss-battle': ['multiple_choice', 'true_false'],
  'put-in-order': ['ordering'],
  'map-challenge': ['multiple_choice'],
  'draw-and-guess': ['short_answer'],
  'word-association': ['short_answer', 'multiple_choice'],
  'mystery-challenge': ['multiple_choice', 'short_answer'],
};

/**
 * Evaluates template compatibility with a quiz's question types and competition mode.
 * Never marks a planned game as launchable until its gameplay is genuinely implemented.
 */
export function evaluateGameTemplateCompatibility(
  gameMode: GameMode,
  questionTypes: QuestionType[],
  competitionMode: CompetitionMode = 'individual',
): GameTemplateCompatibility | null {
  const game = getGameById(gameMode);
  if (!game) return null;

  const isPlayableNow = game.status === 'playable';
  const recommendedQuestionTypes = MODE_RECOMMENDED_QUESTIONS[gameMode];
  const supportsCompetition = game.supportedCompetitionModes.includes(competitionMode);
  const allQuestionsSupported =
    questionTypes.length === 0 || questionTypes.some((qt) => recommendedQuestionTypes.includes(qt));

  let compatibilityNote: string;
  if (!isPlayableNow) {
    compatibilityNote = `${game.name} is currently Planned (${game.targetMilestone}). You can save a quiz draft with this template, but live game launch is disabled until its gameplay is implemented.`;
  } else if (!supportsCompetition) {
    compatibilityNote = `${game.name} does not support ${competitionMode} mode.`;
  } else if (!allQuestionsSupported) {
    compatibilityNote = `${game.name} works best with: ${recommendedQuestionTypes.join(', ')}.`;
  } else {
    compatibilityNote = `${game.name} is compatible and ready.`;
  }

  return {
    game,
    isPlayableNow,
    isLaunchable: isPlayableNow && supportsCompetition,
    recommendedQuestionTypes,
    isCompatibleWithV1QuestionSet: allQuestionsSupported && supportsCompetition,
    compatibilityNote,
  };
}
