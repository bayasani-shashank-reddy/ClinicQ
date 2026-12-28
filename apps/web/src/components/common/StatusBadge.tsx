import type { AppointmentStatus } from '@clinicq/shared';
import {
  Activity,
  AlertCircle,
  BadgeCheck,
  CalendarClock,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';

const STATUS_STYLE: Record<
  AppointmentStatus,
  {
    bg: string;
    fg: string;
    border: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  booked: {
    bg: 'bg-[var(--status-booked-bg)]',
    fg: 'text-[var(--status-booked-fg)]',
    border: 'border-[var(--status-booked-border)]',
    Icon: CalendarClock,
  },
  checked_in: {
    bg: 'bg-[var(--status-checked-in-bg)]',
    fg: 'text-[var(--status-checked-in-fg)]',
    border: 'border-[var(--status-checked-in-border)]',
    Icon: CheckCircle2,
  },
  in_consultation: {
    bg: 'bg-[var(--status-in-consultation-bg)]',
    fg: 'text-[var(--status-in-consultation-fg)]',
    border: 'border-[var(--status-in-consultation-border)]',
    Icon: Activity,
  },
  completed: {
    bg: 'bg-[var(--status-completed-bg)]',
    fg: 'text-[var(--status-completed-fg)]',
    border: 'border-[var(--status-completed-border)]',
    Icon: BadgeCheck,
  },
  cancelled: {
    bg: 'bg-[var(--status-cancelled-bg)]',
    fg: 'text-[var(--status-cancelled-fg)]',
    border: 'border-[var(--status-cancelled-border)]',
    Icon: XCircle,
  },
  no_show: {
    bg: 'bg-[var(--status-no-show-bg)]',
    fg: 'text-[var(--status-no-show-fg)]',
    border: 'border-[var(--status-no-show-border)]',
    Icon: AlertCircle,
  },
};

export function StatusBadge({
  status,
  className,
}: {
  status: AppointmentStatus;
  className?: string;
}) {
  const { t } = useTranslation();
  const cfg = STATUS_STYLE[status];
  const Icon = cfg.Icon;

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold leading-none',
        cfg.bg,
        cfg.fg,
        cfg.border,
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{t(`status.${status}`)}</span>
    </span>
  );
}
