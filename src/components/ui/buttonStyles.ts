import { cn } from '../../utils/cn';

export type ButtonVariant = 'purple' | 'blue' | 'yellow' | 'coral' | 'outline' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  purple:
    'bg-[#7c3aed] text-white border-[#5b21b6] shadow-[0_4px_0_#4c1d95] hover:bg-[#6d28d9] active:translate-y-[2px] active:shadow-[0_2px_0_#4c1d95]',
  blue: 'bg-[#2563eb] text-white border-[#1d4ed8] shadow-[0_4px_0_#1e40af] hover:bg-[#1d4ed8] active:translate-y-[2px] active:shadow-[0_2px_0_#1e40af]',
  yellow:
    'bg-[#facc15] text-[#1e1b4b] border-[#ca8a04] shadow-[0_4px_0_#ca8a04] hover:bg-[#eab308] active:translate-y-[2px] active:shadow-[0_2px_0_#ca8a04]',
  coral:
    'bg-[#ff6b6b] text-white border-[#e11d48] shadow-[0_4px_0_#be123c] hover:bg-[#f43f5e] active:translate-y-[2px] active:shadow-[0_2px_0_#be123c]',
  outline:
    'bg-white text-[#1e1b4b] border-[#e2ddf8] shadow-[0_3px_0_#e2ddf8] hover:border-[#7c3aed] hover:text-[#6d28d9] active:translate-y-[1px]',
  ghost: 'bg-transparent text-[#4b5563] border-transparent hover:bg-[#f3f1ff] hover:text-[#1e1b4b]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'px-3.5 py-2 text-sm rounded-xl',
  md: 'px-5 py-2.5 text-sm sm:text-base rounded-2xl',
  lg: 'px-6 py-3.5 text-base sm:text-lg rounded-2xl',
};

export function getButtonClasses(
  variant: ButtonVariant = 'purple',
  size: ButtonSize = 'md',
  className?: string,
): string {
  return cn(
    'inline-flex items-center justify-center gap-2 font-bold border-2 transition-all duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#7c3aed]/30 disabled:opacity-55 disabled:pointer-events-none',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className,
  );
}
