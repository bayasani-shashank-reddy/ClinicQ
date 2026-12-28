import { Moon, Sun, Sunrise } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';
import { formatClinicTime, getNextNDaysInTimezone } from '@/lib/date';

export interface SlotItemDto {
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  status: 'available' | 'booked' | 'held' | 'past';
  recommended?: boolean;
  recommendationReason?: string | null;
}

function getSlotPeriod(isoDate: string, timezone: string): 'morning' | 'afternoon' | 'evening' {
  const hourStr = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    hour12: false,
  }).format(new Date(isoDate));
  const hour = Number(hourStr) % 24;
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export function DateStrip({
  selectedDate,
  onSelectDate,
  timezone = 'Asia/Kolkata',
}: {
  selectedDate: string;
  onSelectDate: (dateStr: string) => void;
  timezone?: string;
}) {
  const { t, i18n } = useTranslation();
  const days = getNextNDaysInTimezone(7, timezone, i18n.language);

  return (
    <div
      className="no-scrollbar flex gap-2 overflow-x-auto pb-1"
      role="tablist"
      aria-label={t('booking.chooseDateAria')}
    >
      {days.map((d) => {
        const active = d.dateStr === selectedDate;
        return (
          <button
            key={d.dateStr}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelectDate(d.dateStr)}
            className={cn(
              'flex min-h-16 min-w-[72px] shrink-0 flex-col items-center justify-center rounded-card border px-3 py-2 text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
              active
                ? 'border-brand bg-brand text-white shadow-sm'
                : 'border-border-subtle bg-surface text-ink-primary hover:border-brand',
            )}
          >
            <span
              className={cn('text-xs font-medium', active ? 'text-teal-50' : 'text-ink-secondary')}
            >
              {d.isToday ? t('booking.today') : d.weekdayShort}
            </span>
            <span className="mt-0.5 text-lg font-bold tabular-nums leading-none">{d.dayNum}</span>
            <span
              className={cn('mt-0.5 text-[11px]', active ? 'text-teal-50' : 'text-ink-tertiary')}
            >
              {d.monthShort}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function SlotGrid({
  slots,
  timezone = 'Asia/Kolkata',
  selectedSlotStart,
  onSelectSlot,
}: {
  slots: SlotItemDto[];
  timezone?: string;
  selectedSlotStart: string | null;
  onSelectSlot: (slot: SlotItemDto) => void;
}) {
  const { t, i18n } = useTranslation();

  if (slots.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-border-strong bg-surface p-6 text-center text-sm text-ink-secondary">
        {t('booking.noSlots')}
      </p>
    );
  }

  const periodGroups: Array<{
    key: 'morning' | 'afternoon' | 'evening';
    label: string;
    Icon: typeof Sunrise;
    items: SlotItemDto[];
  }> = [
    { key: 'morning', label: t('booking.periodMorning'), Icon: Sunrise, items: [] },
    { key: 'afternoon', label: t('booking.periodAfternoon'), Icon: Sun, items: [] },
    { key: 'evening', label: t('booking.periodEvening'), Icon: Moon, items: [] },
  ];

  for (const slot of slots) {
    const period = getSlotPeriod(slot.slotStart, timezone);
    periodGroups.find((g) => g.key === period)!.items.push(slot);
  }

  const visibleGroups = periodGroups.filter((g) => g.items.length > 0);

  return (
    <div className="space-y-5">
      {visibleGroups.map(({ key, label, Icon, items }) => {
        const openCount = items.filter((s) => s.status === 'available').length;
        return (
          <div key={key} className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink-secondary">
                <Icon className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>{label}</span>
              </h3>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                  openCount > 0 ? 'bg-brand-soft text-brand' : 'bg-muted text-ink-tertiary',
                )}
              >
                {t('booking.openSlotsCount', { count: openCount })}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
              {items.map((slot) => {
                const isAvailable = slot.status === 'available';
                const isSelected = selectedSlotStart === slot.slotStart;
                const statusLabel = t(
                  `booking.slot${slot.status[0]!.toUpperCase()}${slot.status.slice(1)}`,
                );
                const timeLabel = formatClinicTime(slot.slotStart, timezone, i18n.language);

                return (
                  <button
                    key={slot.slotStart}
                    type="button"
                    disabled={!isAvailable}
                    onClick={() => onSelectSlot(slot)}
                    aria-pressed={isSelected}
                    aria-label={t('booking.slotAriaLabel', {
                      time: timeLabel,
                      token: slot.tokenNo,
                      status: statusLabel,
                    })}
                    className={cn(
                      'flex min-h-14 flex-col items-start justify-center rounded-input border px-3 py-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                      isSelected &&
                        'border-brand bg-brand-soft text-brand shadow-xs ring-1 ring-brand',
                      !isSelected &&
                        isAvailable &&
                        'border-border-strong bg-surface text-ink-primary hover:border-brand hover:bg-teal-50/40',
                      !isAvailable &&
                        'cursor-not-allowed border-border-subtle bg-muted text-ink-tertiary opacity-65',
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="text-sm font-bold tabular-nums">{timeLabel}</span>
                      {isAvailable && slot.recommended && (
                        <span
                          title={slot.recommendationReason ?? undefined}
                          className="rounded-full bg-teal-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
                        >
                          Best
                        </span>
                      )}
                    </div>
                    <span className="mt-0.5 text-[11px] font-medium">
                      #{slot.tokenNo} · {statusLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
