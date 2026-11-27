import { useState } from 'react';
import { DEFAULT_ARENA_PREFERENCES, type ArenaPreferencesState } from './arenaPreferences';
import type { CompetitionMode, GradeLevel } from '../game-engine/contracts';
import type { UserRole } from '../types';

/**
 * Lightweight local UI state hook for Sprint 1 role and mode orientation.
 * Does not persist fake sessions or impersonate backend auth.
 */
export function useArenaPreferences() {
  const [preferences, setPreferences] = useState<ArenaPreferencesState>(DEFAULT_ARENA_PREFERENCES);

  const setPreferredRole = (preferredRole: UserRole) => {
    setPreferences((prev) => ({ ...prev, preferredRole }));
  };

  const setPreferredGradeLevel = (preferredGradeLevel: GradeLevel) => {
    setPreferences((prev) => ({ ...prev, preferredGradeLevel }));
  };

  const setPreferredCompetitionMode = (preferredCompetitionMode: CompetitionMode) => {
    setPreferences((prev) => ({ ...prev, preferredCompetitionMode }));
  };

  return {
    preferences,
    setPreferredRole,
    setPreferredGradeLevel,
    setPreferredCompetitionMode,
  };
}
