import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AssignmentDiscoveryView,
  validateSoloCodeInput,
  validateSoloStartNickname,
} from '../../features/solo';
import {
  AssignmentServiceError,
  assignmentService,
  type OpenQuizAssignmentResult,
} from '../../services/assignments';
import { normalizeAssignmentCode } from '../../utils/assignmentCode';

export function StudentAssignmentEntryPage() {
  const { code: routeCodeParam } = useParams<{ code?: string }>();
  const navigate = useNavigate();

  const [codeInput, setCodeInput] = useState<string>(() =>
    routeCodeParam ? normalizeAssignmentCode(routeCodeParam) : '',
  );
  const [codeError, setCodeError] = useState<string | null>(() => {
    if (!routeCodeParam) return null;
    const validation = validateSoloCodeInput(routeCodeParam);
    return validation.valid ? null : (validation.error ?? 'Invalid assignment code.');
  });
  const [nicknameInput, setNicknameInput] = useState('Student');
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [avatarEmoji, setAvatarEmoji] = useState('🚀');

  const [isOpening, setIsOpening] = useState<boolean>(() => {
    if (!routeCodeParam) return false;
    return validateSoloCodeInput(routeCodeParam).valid;
  });
  const [openError, setOpenError] = useState<string | null>(null);
  const [requiredDashboardAction, setRequiredDashboardAction] = useState<string | undefined>();
  const [discoveredAssignment, setDiscoveredAssignment] = useState<OpenQuizAssignmentResult | null>(
    null,
  );

  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const lookupAssignment = useCallback(async (normalizedCode: string) => {
    setIsOpening(true);
    setOpenError(null);
    setStartError(null);
    setRequiredDashboardAction(undefined);

    try {
      const result = await assignmentService.openQuizAssignment(normalizedCode);
      setDiscoveredAssignment(result);
    } catch (error) {
      setDiscoveredAssignment(null);
      if (error instanceof AssignmentServiceError) {
        setOpenError(error.message);
        setRequiredDashboardAction(error.requiredDashboardAction);
      } else {
        setOpenError(error instanceof Error ? error.message : 'Unable to open assignment.');
      }
    } finally {
      setIsOpening(false);
    }
  }, []);

  useEffect(() => {
    if (!routeCodeParam) return;
    const validation = validateSoloCodeInput(routeCodeParam);
    if (!validation.valid) {
      return;
    }

    let active = true;
    assignmentService
      .openQuizAssignment(validation.normalizedCode)
      .then((result) => {
        if (!active) return;
        setDiscoveredAssignment(result);
        setOpenError(null);
        setRequiredDashboardAction(undefined);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setDiscoveredAssignment(null);
        if (error instanceof AssignmentServiceError) {
          setOpenError(error.message);
          setRequiredDashboardAction(error.requiredDashboardAction);
        } else {
          setOpenError(error instanceof Error ? error.message : 'Unable to open assignment.');
        }
      })
      .finally(() => {
        if (active) setIsOpening(false);
      });

    return () => {
      active = false;
    };
  }, [routeCodeParam]);

  const handleSubmitLookup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isOpening || isStarting) return;

    const validation = validateSoloCodeInput(codeInput);
    if (!validation.valid) {
      setCodeError(validation.error ?? 'Enter an 8-character assignment code.');
      setDiscoveredAssignment(null);
      setOpenError(null);
      return;
    }

    setCodeError(null);
    await lookupAssignment(validation.normalizedCode);
  };

  const handleStartOrResume = async () => {
    if (!discoveredAssignment || isStarting) return;

    const isResume = Boolean(discoveredAssignment.activeAttempt);
    let effectiveNickname = 'Student';
    if (!isResume) {
      const nickCheck = validateSoloStartNickname(nicknameInput);
      if (!nickCheck.valid) {
        setNicknameError(nickCheck.error ?? 'Invalid nickname.');
        return;
      }
      effectiveNickname = nickCheck.nickname;
    }

    setNicknameError(null);
    setStartError(null);
    setIsStarting(true);

    try {
      const result = await assignmentService.startAssignmentAttempt({
        assignmentId: discoveredAssignment.assignmentId,
        nickname: effectiveNickname,
        avatarEmoji,
      });

      navigate(`/solo/attempt/${encodeURIComponent(result.attemptId)}`);
    } catch (error) {
      setStartError(error instanceof Error ? error.message : 'Unable to launch solo quiz attempt.');
    } finally {
      setIsStarting(false);
    }
  };

  const handleResetAssignment = () => {
    setDiscoveredAssignment(null);
    setOpenError(null);
    setStartError(null);
    setCodeError(null);
    setNicknameError(null);
  };

  return (
    <AssignmentDiscoveryView
      codeInput={codeInput}
      codeError={codeError}
      nicknameInput={nicknameInput}
      nicknameError={nicknameError}
      avatarEmoji={avatarEmoji}
      isOpening={isOpening}
      openError={openError}
      requiredDashboardAction={requiredDashboardAction}
      discoveredAssignment={discoveredAssignment}
      isStarting={isStarting}
      startError={startError}
      onChangeCode={(next) => {
        setCodeInput(next);
        if (codeError) setCodeError(null);
      }}
      onSubmitLookup={handleSubmitLookup}
      onChangeNickname={(next) => {
        setNicknameInput(next);
        if (nicknameError) setNicknameError(null);
      }}
      onChangeAvatar={setAvatarEmoji}
      onStartOrResume={handleStartOrResume}
      onResetAssignment={handleResetAssignment}
    />
  );
}
