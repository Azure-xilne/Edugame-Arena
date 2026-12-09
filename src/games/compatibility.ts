import type { CompetitionMode, GameMode, QuestionType } from '../game-engine/contracts';
import { getGameCapability } from './capabilities';
import { getGameById, type GameRegistryEntry } from './registry';

export interface GameTemplateCompatibility {
  game: GameRegistryEntry;
  isPlayableNow: boolean;
  isLaunchable: boolean;
  recommendedQuestionTypes: QuestionType[];
  isCompatibleWithV1QuestionSet: boolean;
  compatibilityNote: string;
}

/**
 * Evaluates template compatibility with a quiz's question types and competition mode.
 * Never marks a planned game as launchable until its live gameplay is genuinely implemented.
 */
export function evaluateGameTemplateCompatibility(
  gameMode: GameMode,
  questionTypes: QuestionType[],
  competitionMode: CompetitionMode = 'individual',
): GameTemplateCompatibility | null {
  const game = getGameById(gameMode);
  if (!game) return null;

  const capability = getGameCapability(gameMode);
  const isPlayableNow = game.status === 'playable';
  const recommendedQuestionTypes = [...capability.allowedQuestionTypes];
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
