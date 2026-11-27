import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../utils/cn';

export type CardAccent = 'none' | 'purple' | 'blue' | 'yellow' | 'coral';

const ACCENT_CLASSES: Record<CardAccent, string> = {
  none: '',
  purple: 'border-t-4 border-t-[#7c3aed]',
  blue: 'border-t-4 border-t-[#2563eb]',
  yellow: 'border-t-4 border-t-[#facc15]',
  coral: 'border-t-4 border-t-[#ff6b6b]',
};

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  accent?: CardAccent;
  interactive?: boolean;
  children: ReactNode;
}

export function Card({
  accent = 'none',
  interactive = false,
  className,
  children,
  ...props
}: CardProps) {
  return (
    <div
      className={cn(
        'rounded-3xl bg-white border-2 border-[#e2ddf8] p-5 sm:p-6 shadow-[0_10px_28px_-10px_rgba(109,40,217,0.14)]',
        interactive &&
          'transition-transform duration-150 hover:-translate-y-0.5 hover:shadow-[0_16px_36px_-12px_rgba(37,99,235,0.22)]',
        ACCENT_CLASSES[accent],
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
