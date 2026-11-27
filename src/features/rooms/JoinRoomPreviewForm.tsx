import { useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound } from 'lucide-react';
import { Badge, Button, Card, Input, StatusNotice } from '../../components/ui';
import { joinRoomFormSchema } from '../../schemas/common';
import { formatRoomCodeDisplay, normalizeRoomCode } from '../../utils/roomCode';

export function JoinRoomPreviewForm() {
  const [roomCode, setRoomCode] = useState('');
  const [nickname, setNickname] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ roomCode?: string; nickname?: string }>({});
  const [validatedInput, setValidatedInput] = useState<{
    roomCode: string;
    nickname: string;
  } | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = joinRoomFormSchema.safeParse({ roomCode, nickname });
    if (!result.success) {
      const nextErrors: { roomCode?: string; nickname?: string } = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0];
        if (key === 'roomCode' && !nextErrors.roomCode) {
          nextErrors.roomCode = issue.message;
        }
        if (key === 'nickname' && !nextErrors.nickname) {
          nextErrors.nickname = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setValidatedInput(null);
      return;
    }

    setFieldErrors({});
    setValidatedInput(result.data);
  };

  return (
    <Card accent="blue" className="max-w-xl space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Badge tone="blue">
          <KeyRound className="h-3.5 w-3.5" />
          Schema Validation Ready
        </Badge>
        <span className="text-xs font-semibold text-[#4b5563]">Sprint 1 Form Shell</span>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Input
          label="6-Character Room Code"
          name="roomCode"
          placeholder="e.g. EDU42A"
          value={roomCode}
          onChange={(e) => setRoomCode(normalizeRoomCode(e.target.value))}
          hint={
            roomCode
              ? `Formatted preview: ${formatRoomCodeDisplay(roomCode)}`
              : 'Letters and numbers only'
          }
          error={fieldErrors.roomCode}
          maxLength={6}
          autoComplete="off"
        />

        <Input
          label="Player Nickname"
          name="nickname"
          placeholder="e.g. NovaLearner"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          hint="2 to 20 characters. No registration required."
          error={fieldErrors.nickname}
          maxLength={20}
          autoComplete="off"
        />

        <Button type="submit" variant="blue" size="lg" className="w-full">
          Validate Join Input
          <ArrowRight className="h-4 w-4" />
        </Button>
      </form>

      {validatedInput ? (
        <StatusNotice
          tone="info"
          title={`Input validated for room ${formatRoomCodeDisplay(validatedInput.roomCode)}`}
          description={`Nickname "${validatedInput.nickname}" passed Zod validation. Live room lookup and anonymous player join will connect to Supabase Realtime in Sprint 3 (no fake backend join is simulated).`}
        />
      ) : null}
    </Card>
  );
}
