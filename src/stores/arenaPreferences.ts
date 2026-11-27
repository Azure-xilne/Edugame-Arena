import type { CompetitionMode, GradeLevel } from '../game-engine/contracts';
import type { UserRole } from '../types';

export interface ArenaPreferencesState {
  preferredRole: UserRole;
  preferredGradeLevel: GradeLevel;
  preferredCompetitionMode: CompetitionMode;
}

export const DEFAULT_ARENA_PREFERENCES: ArenaPreferencesState = {
  preferredRole: 'guest_teacher',
  preferredGradeLevel: 'junior_high',
  preferredCompetitionMode: 'individual',
};
