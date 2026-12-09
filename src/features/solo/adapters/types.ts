import type { ComponentType } from 'react';
import type { GameMode } from '../../../game-engine/contracts';
import type { ActiveSoloAttemptViewState } from '../soloStateHelpers';

export interface SoloGameAdapterProps {
  attempt: ActiveSoloAttemptViewState;
  selectedOptionId: string | null;
  nowMs: number;
  timerDeadlineHit: boolean;
  isSubmittingAnswer: boolean;
  isAdvancing: boolean;
  isCompleting: boolean;
  actionError: string | null;
  onSelectOption: (optionId: string) => void;
  onSubmitAnswer: () => void;
  onAdvanceQuestion: () => void;
  onCompleteAttempt: () => void;
  onRefreshState: () => void;
}

export interface SoloGameAdapterEntry {
  readonly gameMode: GameMode;
  readonly label: string;
  readonly isSupported: boolean;
  readonly Component: ComponentType<SoloGameAdapterProps>;
}
