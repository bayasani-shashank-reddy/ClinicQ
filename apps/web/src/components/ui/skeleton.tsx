import { cn } from '@/lib/cn';

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn('animate-pulse rounded-input bg-slate-200/80', className)}
      aria-hidden="true"
    />
  );
}

export function CardSkeleton() {
  return (
    <div className="rounded-card border border-border-subtle bg-surface p-5 shadow-card">
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="mt-3 h-4 w-3/4" />
      <Skeleton className="mt-4 h-12 w-full" />
    </div>
  );
}

export function SlotGridSkeleton() {
  return (
    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
      {Array.from({ length: 8 }, (_, idx) => (
        <Skeleton key={idx} className="h-14 w-full rounded-input" />
      ))}
    </div>
  );
}
