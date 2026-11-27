import { ArrowDown, ArrowUp, CheckCircle2, Circle, Copy, Plus, Trash2, X } from 'lucide-react';
import { Badge, Button, Card, Input } from '../../components/ui';
import { cn } from '../../utils/cn';
import {
  V1_POINTS_PRESETS,
  V1_TIME_LIMIT_PRESETS,
  addMultipleChoiceOption,
  removeMultipleChoiceOption,
  setSingleCorrectOption,
} from './questionHelpers';
import type { Question } from './types';

export interface QuestionEditorCardProps {
  question: Question;
  index: number;
  totalQuestions: number;
  errors?: string[];
  onChange: (updated: Question) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

export function QuestionEditorCard({
  question,
  index,
  totalQuestions,
  errors = [],
  onChange,
  onDuplicate,
  onDelete,
  onMoveUp,
  onMoveDown,
}: QuestionEditorCardProps) {
  const isTrueFalse = question.type === 'true_false';

  const handlePromptChange = (prompt: string) => {
    onChange({ ...question, prompt });
  };

  const handleOptionLabelChange = (optionId: string, label: string) => {
    onChange({
      ...question,
      options: question.options.map((opt) => (opt.id === optionId ? { ...opt, label } : opt)),
    });
  };

  const handleTimeLimitChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    onChange({
      ...question,
      timeLimitSeconds: Number.isNaN(parsed) ? 20 : Math.min(120, Math.max(5, parsed)),
    });
  };

  const handlePointsChange = (raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    onChange({
      ...question,
      points: Number.isNaN(parsed) ? 1000 : Math.min(5000, Math.max(100, parsed)),
    });
  };

  return (
    <Card
      accent={isTrueFalse ? 'blue' : 'purple'}
      className={cn('space-y-5', errors.length > 0 && 'border-[#e11d48] ring-2 ring-[#ff6b6b]/20')}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f3f1ff] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isTrueFalse ? 'blue' : 'purple'}>Question {index + 1}</Badge>
          <Badge tone="neutral">{isTrueFalse ? 'True / False' : 'Multiple Choice'}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={onMoveUp}
            disabled={index === 0}
            aria-label={`Move question ${index + 1} up`}
            title="Move up"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onMoveDown}
            disabled={index === totalQuestions - 1}
            aria-label={`Move question ${index + 1} down`}
            title="Move down"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onDuplicate}
            aria-label={`Duplicate question ${index + 1}`}
            title="Duplicate question"
          >
            <Copy className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Duplicate</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onDelete}
            disabled={totalQuestions <= 1}
            aria-label={`Delete question ${index + 1}`}
            title={totalQuestions <= 1 ? 'A quiz requires at least 1 question' : 'Delete question'}
            className="text-[#be123c] hover:bg-[#ffe4e6] hover:text-[#be123c]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {errors.length > 0 ? (
        <div
          className="rounded-2xl border border-[#fecdd3] bg-[#fff1f2] px-4 py-3 text-xs font-semibold text-[#be123c]"
          role="alert"
        >
          <ul className="list-disc pl-4 space-y-1">
            {errors.map((err, errIdx) => (
              <li key={errIdx}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <Input
        id={`q-${question.id}-prompt`}
        label="Question Prompt"
        placeholder="e.g. What is the value of 3/4 + 1/4?"
        value={question.prompt}
        onChange={(e) => handlePromptChange(e.target.value)}
        maxLength={300}
      />

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-bold text-[#1e1b4b]">
            Answer Options{' '}
            <span className="font-medium text-[#4b5563]">(select exactly 1 correct)</span>
          </p>
          {!isTrueFalse && question.options.length < 6 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChange(addMultipleChoiceOption(question))}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Option
            </Button>
          ) : null}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {question.options.map((option, optIndex) => {
            const isCorrect = question.correctAnswer === option.id;
            return (
              <div
                key={option.id}
                className={cn(
                  'flex items-center gap-2 rounded-2xl border-2 p-2.5 transition-colors',
                  isCorrect
                    ? 'border-emerald-500 bg-emerald-50/70'
                    : 'border-[#e2ddf8] bg-[#faf9ff]',
                )}
              >
                <button
                  type="button"
                  onClick={() => onChange(setSingleCorrectOption(question, option.id))}
                  aria-pressed={isCorrect}
                  aria-label={`Mark option ${optIndex + 1} as correct answer`}
                  className={cn(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 transition-colors cursor-pointer',
                    isCorrect
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-[#e2ddf8] bg-white text-[#4b5563] hover:border-[#7c3aed]',
                  )}
                >
                  {isCorrect ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <Circle className="h-4 w-4" />
                  )}
                </button>

                <input
                  type="text"
                  aria-label={`Option ${optIndex + 1} text`}
                  value={option.label}
                  disabled={isTrueFalse}
                  onChange={(e) => handleOptionLabelChange(option.id, e.target.value)}
                  placeholder={`Option ${String.fromCharCode(65 + optIndex)}`}
                  maxLength={160}
                  className="min-w-0 flex-1 rounded-xl border border-transparent bg-white px-3 py-2 text-sm font-semibold text-[#1e1b4b] placeholder:text-[#9ca3af] focus:border-[#7c3aed] focus:outline-none disabled:bg-transparent"
                />

                {!isTrueFalse && question.options.length > 2 ? (
                  <button
                    type="button"
                    onClick={() => onChange(removeMultipleChoiceOption(question, option.id))}
                    aria-label={`Remove option ${optIndex + 1}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#4b5563] hover:bg-[#ffe4e6] hover:text-[#be123c] cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <label
            htmlFor={`q-${question.id}-time`}
            className="block text-sm font-bold text-[#1e1b4b]"
          >
            Time Limit (seconds)
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {V1_TIME_LIMIT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onChange({ ...question, timeLimitSeconds: preset })}
                className={cn(
                  'rounded-xl border px-2.5 py-1 text-xs font-bold cursor-pointer',
                  question.timeLimitSeconds === preset
                    ? 'border-[#5b21b6] bg-[#7c3aed] text-white'
                    : 'border-[#e2ddf8] bg-white text-[#4b5563] hover:border-[#7c3aed]',
                )}
              >
                {preset}s
              </button>
            ))}
            <input
              id={`q-${question.id}-time`}
              type="number"
              min={5}
              max={120}
              value={question.timeLimitSeconds}
              onChange={(e) => handleTimeLimitChange(e.target.value)}
              className="w-20 rounded-xl border-2 border-[#e2ddf8] bg-white px-2.5 py-1 text-xs font-bold text-[#1e1b4b] focus:border-[#7c3aed] focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor={`q-${question.id}-points`}
            className="block text-sm font-bold text-[#1e1b4b]"
          >
            Base Points
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {V1_POINTS_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onChange({ ...question, points: preset })}
                className={cn(
                  'rounded-xl border px-2.5 py-1 text-xs font-bold cursor-pointer',
                  question.points === preset
                    ? 'border-[#1d4ed8] bg-[#2563eb] text-white'
                    : 'border-[#e2ddf8] bg-white text-[#4b5563] hover:border-[#2563eb]',
                )}
              >
                {preset}
              </button>
            ))}
            <input
              id={`q-${question.id}-points`}
              type="number"
              min={100}
              max={5000}
              step={100}
              value={question.points}
              onChange={(e) => handlePointsChange(e.target.value)}
              className="w-24 rounded-xl border-2 border-[#e2ddf8] bg-white px-2.5 py-1 text-xs font-bold text-[#1e1b4b] focus:border-[#2563eb] focus:outline-none"
            />
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`q-${question.id}-explanation`}
          className="block text-sm font-bold text-[#1e1b4b]"
        >
          Answer Explanation <span className="font-normal text-[#4b5563]">(optional)</span>
        </label>
        <textarea
          id={`q-${question.id}-explanation`}
          rows={2}
          maxLength={400}
          value={question.explanation ?? ''}
          onChange={(e) => onChange({ ...question, explanation: e.target.value })}
          placeholder="Optional feedback shown after students answer this question."
          className="w-full rounded-2xl border-2 border-[#e2ddf8] bg-white px-4 py-2.5 text-sm font-medium text-[#1e1b4b] placeholder:text-[#9ca3af] focus:border-[#7c3aed] focus:outline-none focus:ring-4 focus:ring-[#7c3aed]/20"
        />
      </div>
    </Card>
  );
}
