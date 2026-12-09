import { z } from 'zod';
import { GAME_REGISTRY } from '../games/registry';
import { competitionModeSchema } from './common';

const GAME_MODE_IDS = GAME_REGISTRY.map((g) => g.id) as [string, ...string[]];

export const gradeLevelSchema = z.enum(['elementary', 'junior_high', 'senior_high']);
export const quizStatusSchema = z.enum(['draft', 'ready']);
export const gameModeSchema = z.enum(GAME_MODE_IDS);
export const supportedV1QuestionTypeSchema = z.enum(['multiple_choice', 'true_false']);

export const questionOptionSchema = z.object({
  id: z.string().trim().min(1, 'Option ID is required.'),
  label: z
    .string()
    .trim()
    .min(1, 'Answer option text cannot be empty.')
    .max(160, 'Answer option must be 160 characters or fewer.'),
  isCorrect: z.boolean().optional(),
});

export const questionSchema = z
  .object({
    id: z.string().trim().min(1),
    quizId: z.string().trim().min(1),
    orderIndex: z.number().int().min(0),
    type: supportedV1QuestionTypeSchema,
    prompt: z
      .string()
      .trim()
      .min(3, 'Question prompt must be at least 3 characters.')
      .max(300, 'Question prompt must be 300 characters or fewer.'),
    options: z.array(questionOptionSchema).min(2, 'At least 2 answer options are required.').max(6),
    correctAnswer: z.string().trim().min(1, 'Please select one correct answer.'),
    explanation: z.string().trim().max(400).optional(),
    points: z
      .number()
      .int('Points must be a whole number.')
      .min(100, 'Points must be at least 100.')
      .max(5000, 'Points cannot exceed 5,000.'),
    timeLimitSeconds: z
      .number()
      .int('Time limit must be a whole number.')
      .min(5, 'Time limit must be at least 5 seconds.')
      .max(120, 'Time limit cannot exceed 120 seconds.'),
    mediaUrl: z.string().trim().optional(),
  })
  .superRefine((question, ctx) => {
    if (question.type === 'true_false' && question.options.length !== 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'True or False questions must have exactly 2 options.',
      });
    }

    const optionIds = new Set(question.options.map((opt) => opt.id));
    if (optionIds.size !== question.options.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['options'],
        message: 'Option IDs must be unique.',
      });
    }

    const matchingCorrectOptions = question.options.filter(
      (opt) => opt.id === question.correctAnswer,
    );
    if (matchingCorrectOptions.length !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['correctAnswer'],
        message: 'Select exactly one valid correct answer option.',
      });
    }
  });

export const quizDraftInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Quiz title must be at least 3 characters.')
    .max(120, 'Quiz title must be 120 characters or fewer.'),
  description: z
    .string()
    .trim()
    .max(500, 'Description must be 500 characters or fewer.')
    .optional()
    .default(''),
  subject: z
    .string()
    .trim()
    .min(2, 'Subject is required.')
    .max(60, 'Subject must be 60 characters or fewer.'),
  gradeLevel: gradeLevelSchema,
  gameMode: gameModeSchema,
  competitionMode: competitionModeSchema.default('individual'),
  status: quizStatusSchema.default('draft'),
  questions: z
    .array(questionSchema)
    .min(1, 'Add at least 1 question before saving the quiz.')
    .max(50, 'A single V1 quiz supports up to 50 questions.'),
});

export const localQuizOwnershipStatusSchema = z.enum([
  'verified_auth_user',
  'unverified_local_recovery',
]);

export const persistedQuizSchema = quizDraftInputSchema.extend({
  id: z.string().trim().min(1),
  teacherId: z.string().trim().min(1),
  ownerAuthId: z.string().trim().min(1).optional(),
  ownershipStatus: localQuizOwnershipStatusSchema.optional(),
  createdInSessionId: z.string().trim().min(1).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const quizStorageEnvelopeSchema = z.object({
  version: z.literal(1),
  quizzes: z.array(z.unknown()),
});

export type QuizDraftValidationResult = z.infer<typeof quizDraftInputSchema>;
