import type { InputHTMLAttributes } from 'react';
import { cn } from '../../utils/cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
}

export function Input({ id, label, hint, error, className, ...props }: InputProps) {
  const inputId = id ?? label?.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  return (
    <div className="space-y-1.5">
      {label ? (
        <label htmlFor={inputId} className="block text-sm font-bold text-[#1e1b4b]">
          {label}
        </label>
      ) : null}
      <input
        id={inputId}
        className={cn(
          'w-full rounded-2xl border-2 bg-white px-4 py-3 text-base font-medium text-[#1e1b4b] placeholder:text-[#9ca3af] transition-colors focus:outline-none focus:ring-4',
          error
            ? 'border-[#e11d48] focus:border-[#e11d48] focus:ring-[#ff6b6b]/25'
            : 'border-[#e2ddf8] focus:border-[#7c3aed] focus:ring-[#7c3aed]/20',
          className,
        )}
        {...props}
      />
      {error ? (
        <p className="text-xs font-semibold text-[#e11d48]" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-[#4b5563]">{hint}</p>
      ) : null}
    </div>
  );
}
