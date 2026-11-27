import { z } from 'zod';

export const roomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{6}$/, 'Room code must be 6 letters or numbers.');

export const nicknameSchema = z
  .string()
  .trim()
  .min(2, 'Nickname must be at least 2 characters.')
  .max(20, 'Nickname must be 20 characters or fewer.')
  .regex(/^[a-zA-Z0-9 _-]+$/, 'Use letters, numbers, spaces, hyphens, or underscores.');

export const competitionModeSchema = z.enum(['individual', 'team_battle']);

export const joinRoomFormSchema = z.object({
  roomCode: roomCodeSchema,
  nickname: nicknameSchema,
});

export type JoinRoomFormValues = z.infer<typeof joinRoomFormSchema>;
