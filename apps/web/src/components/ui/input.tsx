import * as React from 'react';
import { cn } from '@/lib/cn';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, hasError, ...props }, ref) => (
    <input
      ref={ref}
      aria-invalid={hasError ? true : props['aria-invalid']}
      className={cn(
        'min-h-12 w-full rounded-input border bg-surface px-3.5 py-2.5 text-base text-ink-primary placeholder:text-ink-tertiary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60',
        hasError ? 'border-[#B91C1C]' : 'border-border-strong',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';
