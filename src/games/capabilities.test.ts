import { describe, expect, it } from 'vitest';
import {
  GAME_CAPABILITIES,
  GAME_REGISTRY,
  getAllowedQuestionTypesForGameMode,
  getGameCapability,
  isGameModeSoloAssignmentEnabled,
  isRegisteredGameMode,
  listAllGameCapabilities,
  validateQuestionTypesForGameMode,
} from './index';

describe('GAME_CAPABILITIES (20 Mini-Games Registry)', () => {
  it('defines capabilities for every official game in GAME_REGISTRY in exact order', () => {
    const allCaps = listAllGameCapabilities();
    expect(allCaps).toHaveLength(20);
    expect(allCaps.map((c) => c.id)).toEqual(GAME_REGISTRY.map((g) => g.id));
    expect(Object.keys(GAME_CAPABILITIES)).toHaveLength(20);
  });

  it('enables Create Assignment solo gate for quick-quiz and true-false after Migration 12', () => {
    expect(isGameModeSoloAssignmentEnabled('quick-quiz')).toBe(true);
    expect(isGameModeSoloAssignmentEnabled('true-false')).toBe(true);

    const enabledModes = listAllGameCapabilities()
      .filter((c) => c.isSoloAssignmentEnabled)
      .map((c) => c.id);
    expect(enabledModes).toEqual(['quick-quiz', 'true-false']);
  });

  it('marks True or False adapter implemented and assignment-enabled with strict true_false rules', () => {
    const tf = getGameCapability('true-false');
    expect(tf.supportsSoloPlay).toBe(true);
    expect(tf.requiresMultiplayer).toBe(false);
    expect(tf.isSoloAdapterImplemented).toBe(true);
    expect(tf.isSoloAssignmentEnabled).toBe(true);
    expect(tf.isLivePlayableNow).toBe(false);
    expect(tf.allowedQuestionTypes).toEqual(['true_false']);
    expect(tf.answerPayloadKind).toBe('option_uuid');
    expect(tf.defaultTimeLimitSeconds).toBe(15);
    expect(tf.supportsShuffleOptions).toBe(false);
  });

  it('marks multiplayer-dependent modes explicitly instead of claiming solo availability', () => {
    expect(getGameCapability('draw-and-guess')).toMatchObject({
      supportsSoloPlay: false,
      requiresMultiplayer: true,
      isSoloAssignmentEnabled: false,
    });
    expect(getGameCapability('fastest-finger')).toMatchObject({
      supportsSoloPlay: false,
      requiresMultiplayer: true,
      isSoloAssignmentEnabled: false,
    });
  });

  it('validates allowed question types per game mode cleanly', () => {
    expect(getAllowedQuestionTypesForGameMode('quick-quiz')).toEqual([
      'multiple_choice',
      'true_false',
    ]);

    expect(
      validateQuestionTypesForGameMode('quick-quiz', ['multiple_choice', 'true_false']),
    ).toMatchObject({
      valid: true,
      incompatibleTypes: [],
    });

    expect(validateQuestionTypesForGameMode('true-false', ['true_false'])).toMatchObject({
      valid: true,
      incompatibleTypes: [],
    });

    expect(
      validateQuestionTypesForGameMode('true-false', ['true_false', 'multiple_choice']),
    ).toMatchObject({
      valid: false,
      incompatibleTypes: ['multiple_choice'],
    });

    expect(isRegisteredGameMode('quick-quiz')).toBe(true);
    expect(isRegisteredGameMode('true-false')).toBe(true);
    expect(isRegisteredGameMode('unknown-game')).toBe(false);
  });
});
