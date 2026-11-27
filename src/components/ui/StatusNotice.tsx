import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { cn } from '../../utils/cn';

export type NoticeTone = 'info' | 'warning' | 'ready';

const TONE_MAP: Record<NoticeTone, { wrapper: string; icon: typeof Info }> = {
  info: {
    wrapper: 'bg-[#eff6ff] border-[#bfdbfe] text-[#1e3a8a]',
    icon: Info,
  },
  warning: {
    wrapper: 'bg-[#fefce8] border-[#fde047] text-[#713f12]',
    icon: AlertCircle,
  },
  ready: {
    wrapper: 'bg-emerald-50 border-emerald-200 text-emerald-900',
    icon: CheckCircle2,
  },
};

export interface StatusNoticeProps {
  tone?: NoticeTone;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function StatusNotice({
  tone = 'info',
  title,
  description,
  action,
  className,
}: StatusNoticeProps) {
  const { wrapper, icon: Icon } = TONE_MAP[tone];

  return (
    <div
      className={cn(
        'flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3.5',
        wrapper,
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <Icon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="text-sm font-bold">{title}</p>
          <p className="text-xs sm:text-sm opacity-90">{description}</p>
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
