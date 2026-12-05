export interface StructuredEdgeError {
  status: number;
  code: string;
  message: string;
}

export class EdgeRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'EdgeRequestError';
    this.status = status;
    this.code = code;
  }
}

const KNOWN_ERROR_RULES: Array<{
  token: string;
  status: number;
  code: string;
  message: string;
}> = [
  {
    token: 'account_deletion_pending',
    status: 403,
    code: 'account_deletion_pending',
    message: 'Account deletion is pending; mutations are disabled.',
  },
  {
    token: 'profile_required',
    status: 403,
    code: 'profile_required',
    message: 'Active user profile is required before performing this operation.',
  },
  {
    token: 'not_quiz_owner',
    status: 403,
    code: 'not_quiz_owner',
    message: 'You are not authorized to assign this quiz.',
  },
  {
    token: 'not_assignment_owner',
    status: 403,
    code: 'not_assignment_owner',
    message: 'You are not authorized to modify this assignment.',
  },
  {
    token: 'teacher_cannot_attempt',
    status: 403,
    code: 'teacher_cannot_attempt',
    message: 'Teachers cannot start student attempts on their own assignment.',
  },
  {
    token: 'not_attempt_owner',
    status: 403,
    code: 'not_attempt_owner',
    message: 'You are not authorized to access or mutate this solo attempt.',
  },
  {
    token: 'quiz_not_found',
    status: 404,
    code: 'quiz_not_found',
    message: 'Quiz not found.',
  },
  {
    token: 'assignment_not_found',
    status: 404,
    code: 'assignment_not_found',
    message: 'Assignment not found.',
  },
  {
    token: 'attempt_not_found',
    status: 404,
    code: 'attempt_not_found',
    message: 'Solo attempt not found.',
  },
  {
    token: 'session_question_not_found',
    status: 404,
    code: 'session_question_not_found',
    message: 'Session question not found for this attempt.',
  },
  {
    token: 'session_not_found',
    status: 404,
    code: 'session_not_found',
    message: 'Game session not found.',
  },
  {
    token: 'room_not_found',
    status: 404,
    code: 'room_not_found',
    message: 'Game room not found.',
  },
  {
    token: 'quiz_deleted',
    status: 409,
    code: 'quiz_deleted',
    message: 'Deleted quizzes cannot be assigned.',
  },
  {
    token: 'quiz_not_ready',
    status: 409,
    code: 'quiz_not_ready',
    message: 'Quiz must be saved with ready status before assigning or starting.',
  },
  {
    token: 'assignment_archived',
    status: 409,
    code: 'assignment_archived',
    message: 'Archived assignments cannot be reactivated.',
  },
  {
    token: 'assignment_unavailable',
    status: 409,
    code: 'assignment_unavailable',
    message: 'Assignment is no longer available.',
  },
  {
    token: 'assignment_closed',
    status: 409,
    code: 'assignment_closed',
    message: 'Assignment is not currently active.',
  },
  {
    token: 'assignment_not_open_yet',
    status: 409,
    code: 'assignment_not_open_yet',
    message: 'Assignment is not open yet.',
  },
  {
    token: 'assignment_expired',
    status: 409,
    code: 'assignment_expired',
    message: 'Assignment deadline has passed.',
  },
  {
    token: 'max_attempts_reached',
    status: 409,
    code: 'max_attempts_reached',
    message: 'Maximum number of attempts has been reached for this assignment.',
  },
  {
    token: 'attempt_state_unavailable',
    status: 409,
    code: 'attempt_state_unavailable',
    message: 'Attempt state is unavailable.',
  },
  {
    token: 'attempt_completed',
    status: 409,
    code: 'attempt_completed',
    message: 'Attempt is already completed.',
  },
  {
    token: 'round_closed',
    status: 409,
    code: 'round_closed',
    message: 'Question is not currently accepting answers.',
  },
  {
    token: 'deadline_expired',
    status: 409,
    code: 'deadline_expired',
    message: 'Question timer deadline expired.',
  },
  {
    token: 'stale_question_index',
    status: 409,
    code: 'stale_question_index',
    message: 'Question progress is out of sync with server state; refresh attempt state.',
  },
  {
    token: 'no_more_questions',
    status: 409,
    code: 'no_more_questions',
    message: 'No remaining questions exist in this solo attempt.',
  },
  {
    token: 'answer_required_before_advance',
    status: 409,
    code: 'answer_required_before_advance',
    message: 'Submit the current question before advancing.',
  },
  {
    token: 'questions_remaining',
    status: 409,
    code: 'questions_remaining',
    message: 'Complete all remaining questions before finishing.',
  },
  {
    token: 'answer_required_before_complete',
    status: 409,
    code: 'answer_required_before_complete',
    message: 'Submit the final question before completing.',
  },
  {
    token: 'unsupported_game_mode',
    status: 422,
    code: 'unsupported_game_mode',
    message: 'Only quick-quiz is supported in Solo V1.',
  },
  {
    token: 'quiz_has_no_questions',
    status: 422,
    code: 'quiz_has_no_questions',
    message: 'Quiz must contain at least one question.',
  },
  {
    token: 'unsupported_question_type',
    status: 422,
    code: 'unsupported_question_type',
    message: 'Solo V1 supports multiple_choice and true_false questions only.',
  },
  {
    token: 'invalid_max_attempts',
    status: 400,
    code: 'invalid_max_attempts',
    message: 'maxAttempts must be null (unlimited) or an integer between 1 and 50.',
  },
  {
    token: 'invalid_due_date',
    status: 400,
    code: 'invalid_due_date',
    message: 'dueAt must be strictly after availableFrom.',
  },
  {
    token: 'invalid_nickname',
    status: 400,
    code: 'invalid_nickname',
    message:
      'Nickname must be 2-20 characters using letters, numbers, spaces, hyphens, or underscores.',
  },
  {
    token: 'invalid_answer_format',
    status: 400,
    code: 'invalid_answer_format',
    message: 'Submitted answer must be a valid option UUID for the active question.',
  },
  {
    token: 'assignment_code_allocation_failed',
    status: 503,
    code: 'assignment_code_allocation_failed',
    message: 'Unable to allocate an assignment code right now. Please retry.',
  },
  {
    token: 'room_code_allocation_failed',
    status: 503,
    code: 'room_code_allocation_failed',
    message: 'Unable to start a solo session code right now. Please retry.',
  },
];

export function mapDatabaseErrorToHttp(error: {
  message?: string;
  code?: string;
}): StructuredEdgeError {
  const rawMessage = error.message ?? '';
  const lower = rawMessage.toLowerCase();

  for (const rule of KNOWN_ERROR_RULES) {
    if (lower.includes(rule.token)) {
      return {
        status: rule.status,
        code: rule.code,
        message: rule.message,
      };
    }
  }

  if (error.code === '42501') {
    return {
      status: 403,
      code: 'forbidden',
      message: 'You are not authorized to perform this operation.',
    };
  }

  if (error.code === 'P0002') {
    return {
      status: 404,
      code: 'not_found',
      message: 'Requested record was not found.',
    };
  }

  if (error.code === '22023' || error.code === '22P02') {
    return {
      status: 400,
      code: 'invalid_input',
      message: 'Request contained invalid or out-of-range parameters.',
    };
  }

  if (error.code === 'P0001') {
    return {
      status: 409,
      code: 'state_conflict',
      message: 'Operation conflicts with the current assignment or attempt state.',
    };
  }

  return {
    status: 500,
    code: 'internal_error',
    message: 'Unable to complete the requested operation right now.',
  };
}
