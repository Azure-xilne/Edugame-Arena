import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../utils/cn';

export type BadgeTone = 'purple' | 'blue' | 'yellow' | 'coral' | 'neutral' | 'success';

const TONE_CLASSES: Record<BadgeTone, string> = {
  purple: 'bg-[#ede9fe] text-[#5b21b6] border-[#ddd6fe]',
  blue: 'bg-[#dbeafe] text-[#1d4ed8] border-[#bfdbfe]',
  yellow: 'bg-[#fef9c3] text-[#854d0e] border-[#fde047]',
  coral: 'bg-[#ffe4e6] text-[#be123c] border-[#fecdd3]',
  neutral: 'bg-[#f3f1ff] text-[#4b5563] border-[#e2ddf8]',
  success: 'bg-emerald-100 text-emerald-800 border-emerald-200',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  children: ReactNode;
}

export function Badge({ tone = 'neutral', className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold tracking-wide',
        TONE_CLASSES[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
