import * as React from 'react';
import { Bell, Clock, PauseCircle, Radio, Sun, Wifi } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { StatusBadge } from '@/components/common/StatusBadge';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Card, CardContent } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatClinicTime } from '@/lib/date';
import { useQueueSocket } from './useQueueSocket';

export function LiveToken() {
  const { t, i18n } = useTranslation();
  const [searchParams] = useSearchParams();
  const appointmentId = searchParams.get('appointmentId') ?? undefined;

  const { data, isLoading, isError, error, refetch, socketConnected } =
    useQueueSocket(appointmentId);
  const [wakeLockActive, setWakeLockActive] = React.useState(false);
  const prevAheadRef = React.useRef<number | null>(null);

  // Request Screen Wake Lock so the phone stays awake while watching the queue
  React.useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    let released = false;

    const acquire = async () => {
      try {
        if ('wakeLock' in navigator && document.visibilityState === 'visible') {
          sentinel = await navigator.wakeLock.request('screen');
          if (!released) setWakeLockActive(true);
        }
      } catch {
        setWakeLockActive(false);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void sentinel?.release().catch(() => undefined);
    };
  }, []);

  // Vibrate gently once when patients ahead drops to 2 or fewer
  React.useEffect(() => {
    if (!data) return;
    const isWaiting = data.status === 'booked' || data.status === 'checked_in';
    if (isWaiting && data.patientsAhead <= 2 && prevAheadRef.current !== data.patientsAhead) {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate([200, 100, 200]);
        } catch {
          // ignore if disallowed
        }
      }
    }
    prevAheadRef.current = data.patientsAhead;
  }, [data]);

  const noActive = error instanceof ApiError && error.status === 404;

  return (
    <PatientLayout>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-ink-primary">{t('tracking.title')}</h1>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold',
              socketConnected ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-800',
            )}
          >
            {socketConnected ? (
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {socketConnected ? t('tracking.liveConnected') : t('tracking.pollingFallback')}
            </span>
          </span>
        </div>

        {isLoading && <CardSkeleton />}

        {noActive && (
          <EmptyState
            title={t('tracking.noActiveVisit')}
            action={
              <Link
                to="/book"
                className="inline-flex min-h-12 items-center rounded-input bg-brand px-5 font-semibold text-white hover:bg-brand-hover"
              >
                {t('appointments.bookNow')}
              </Link>
            }
          />
        )}

        {isError && !noActive && (
          <ErrorState
            message={error instanceof Error ? error.message : t('tracking.loadError')}
            onRetry={() => void refetch()}
          />
        )}

        {data && (
          <div className="space-y-4" aria-live="polite">
            {data.queueStatus === 'paused' && (
              <div
                role="status"
                className="flex items-center gap-2.5 rounded-card border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-950"
              >
                <PauseCircle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
                <span>
                  {t('tracking.pausedBanner', {
                    note: data.delayNote ?? t('tracking.defaultDelayNote'),
                  })}
                </span>
              </div>
            )}

            {(data.status === 'booked' || data.status === 'checked_in') &&
              data.patientsAhead <= 2 && (
                <div
                  role="status"
                  className="animate-turn-near flex items-center gap-2.5 rounded-card border border-brand-border bg-brand-soft p-4 text-sm font-bold text-brand"
                >
                  <Bell className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span>{t('tracking.turnNearBanner')}</span>
                </div>
              )}

            <Card className="overflow-hidden border-t-4 border-t-brand shadow-elevated">
              <CardContent className="space-y-5 p-6">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-ink-secondary">{data.clinicName}</p>
                    <h2 className="text-xl font-bold text-ink-primary">
                      {data.doctorName}
                      {data.roomLabel ? ` · ${data.roomLabel}` : ''}
                    </h2>
                    <p className="text-sm text-ink-secondary">
                      {t('tracking.slotTimeLabel', {
                        time: formatClinicTime(data.slotStart, 'Asia/Kolkata', i18n.language),
                      })}
                    </p>
                  </div>
                  <StatusBadge status={data.status} />
                </div>

                {/* Progress journey strip */}
                <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
                  {(['booked', 'checked_in', 'in_consultation', 'completed'] as const).map(
                    (step, idx) => {
                      const order = ['booked', 'checked_in', 'in_consultation', 'completed'];
                      const currentIdx = order.indexOf(data.status);
                      const reached = currentIdx >= idx;
                      return (
                        <div key={step} className="space-y-1">
                          <div
                            className={
                              reached
                                ? 'h-1.5 w-full rounded-full bg-brand transition-colors'
                                : 'h-1.5 w-full rounded-full bg-slate-200'
                            }
                          />
                        </div>
                      );
                    },
                  )}
                </div>

                {/* Three huge numbers */}
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-card bg-muted px-2 py-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary">
                      {t('tracking.nowServing')}
                    </p>
                    <p className="mt-1 text-4xl font-extrabold tabular-nums text-ink-primary transition-all sm:text-5xl">
                      {data.nowServingToken}
                    </p>
                  </div>

                  <div className="rounded-card border-2 border-brand-border bg-brand-soft/70 px-2 py-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-brand">
                      {t('tracking.yourToken')}
                    </p>
                    <p className="mt-1 text-4xl font-extrabold tabular-nums text-brand sm:text-5xl">
                      {data.yourToken}
                    </p>
                  </div>

                  <div className="rounded-card bg-muted px-2 py-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary">
                      {t('tracking.patientsAhead')}
                    </p>
                    <p className="mt-1 text-4xl font-extrabold tabular-nums text-ink-primary transition-all sm:text-5xl">
                      {data.patientsAhead}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-muted px-4 py-3.5">
                  <span className="flex items-center gap-2 text-sm font-semibold text-ink-secondary">
                    <Clock className="h-4 w-4 text-brand" aria-hidden="true" />
                    <span>{t('tracking.estimatedWait')}</span>
                  </span>
                  <span className="text-base font-extrabold text-ink-primary">
                    {data.waitEstimate.maxMinutes === 0
                      ? t('tracking.waitNext')
                      : t('tracking.waitRange', {
                          min: data.waitEstimate.minMinutes,
                          max: data.waitEstimate.maxMinutes,
                        })}
                  </span>
                </div>

                {wakeLockActive && (
                  <p className="flex items-center justify-center gap-1.5 text-xs font-medium text-ink-tertiary">
                    <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('tracking.wakeLockActive')}</span>
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </PatientLayout>
  );
}
