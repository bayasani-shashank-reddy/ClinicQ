import type { AppointmentStatus } from '@clinicq/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CalendarPlus, Clock, QrCode, Star } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { QrPassCard } from '@/components/common/QrPassCard';
import { StatusBadge } from '@/components/common/StatusBadge';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { CardSkeleton, SlotGridSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { DateStrip, SlotGrid, type SlotItemDto } from '@/features/booking/SlotGrid';
import { ApiError, apiFetch } from '@/lib/api';
import {
  formatClinicDate,
  formatClinicTime,
  getNextNDaysInTimezone,
  minutesUntil,
} from '@/lib/date';
import { downloadAppointmentIcs } from '@/lib/ics';

export interface MyAppointmentDto {
  id: string;
  doctorId: string;
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  status: AppointmentStatus;
  feedback?: { id: string; rating: number } | null;
  doctor: {
    id: string;
    specialization: string;
    slotMinutes: number;
    user: { name: string };
  };
  clinic: {
    id: string;
    name: string;
    address: string;
    timezone: string;
    slug: string;
  };
}

export function CancelDialog({
  appointment,
  onClose,
}: {
  appointment: MyAppointmentDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const minsLeft = appointment ? minutesUntil(appointment.slotStart) : 0;
  const blocked = minsLeft < 60;

  const cancelMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/appointments/${appointment!.id}/cancel`, {
        method: 'PATCH',
        body: { reason: 'Cancelled by patient' },
      }),
    onSuccess: () => {
      showToast(t('appointments.cancelledToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
      onClose();
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('appointments.cancelError'), 'error');
    },
  });

  return (
    <Dialog
      open={Boolean(appointment)}
      onClose={onClose}
      title={t('appointments.cancelTitle')}
      description={
        appointment
          ? `${appointment.doctor.user.name} · ${t('booking.dateAtTime', {
              date: formatClinicDate(
                appointment.slotStart,
                appointment.clinic.timezone,
                i18n.language,
              ),
              time: formatClinicTime(
                appointment.slotStart,
                appointment.clinic.timezone,
                i18n.language,
              ),
            })}`
          : undefined
      }
    >
      <div className="space-y-4">
        <div
          className={
            blocked
              ? 'rounded-input border border-red-200 bg-red-50 p-3 text-sm font-medium text-[#B91C1C]'
              : 'rounded-input bg-muted p-3 text-sm text-ink-secondary'
          }
        >
          {blocked ? t('appointments.cancelBlocked') : t('appointments.cancelCutoffInfo')}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>
            {t('app.back')}
          </Button>
          <Button
            variant="danger"
            disabled={blocked}
            loading={cancelMutation.isPending}
            onClick={() => cancelMutation.mutate()}
          >
            {t('appointments.confirmCancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function RescheduleDialog({
  appointment,
  onClose,
}: {
  appointment: MyAppointmentDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const tz = appointment?.clinic.timezone ?? 'Asia/Kolkata';
  const defaultDate = React.useMemo(
    () => getNextNDaysInTimezone(1, tz, i18n.language)[0]!.dateStr,
    [tz, i18n.language],
  );
  const [dateStr, setDateStr] = React.useState(defaultDate);
  const [selectedSlot, setSelectedSlot] = React.useState<SlotItemDto | null>(null);

  React.useEffect(() => {
    setDateStr(defaultDate);
  }, [appointment?.id, defaultDate]);

  React.useEffect(() => {
    setSelectedSlot(null);
  }, [appointment?.id, dateStr]);

  const minsLeft = appointment ? minutesUntil(appointment.slotStart) : 0;
  const blocked = minsLeft < 60;

  const slotsQuery = useQuery({
    queryKey: ['reschedule-slots', appointment?.doctorId, dateStr],
    queryFn: () =>
      apiFetch<{ slots: SlotItemDto[]; timezone: string }>(
        `/doctors/${appointment!.doctorId}/slots?date=${dateStr}`,
      ),
    enabled: Boolean(appointment) && !blocked,
  });

  const rescheduleMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/appointments/${appointment!.id}/reschedule`, {
        method: 'PATCH',
        body: { slotStart: selectedSlot!.slotStart },
      }),
    onSuccess: () => {
      showToast(t('appointments.rescheduledToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
      onClose();
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('appointments.rescheduleError'), 'error');
      void slotsQuery.refetch();
    },
  });

  return (
    <Dialog
      open={Boolean(appointment)}
      onClose={onClose}
      title={t('appointments.rescheduleTitle')}
      className="max-w-lg"
    >
      <div className="space-y-4">
        <p className="rounded-input bg-muted p-3 text-sm text-ink-secondary">
          {blocked ? t('appointments.cancelBlocked') : t('appointments.rescheduleCutoffInfo')}
        </p>

        {!blocked && (
          <>
            <DateStrip selectedDate={dateStr} onSelectDate={setDateStr} timezone={tz} />
            <div className="max-h-64 overflow-y-auto pr-1">
              {slotsQuery.isLoading ? (
                <SlotGridSkeleton />
              ) : slotsQuery.isError ? (
                <ErrorState
                  message={t('booking.loadSlotsError')}
                  onRetry={() => void slotsQuery.refetch()}
                />
              ) : (
                <SlotGrid
                  slots={slotsQuery.data?.slots ?? []}
                  timezone={tz}
                  selectedSlotStart={selectedSlot?.slotStart ?? null}
                  onSelectSlot={setSelectedSlot}
                />
              )}
            </div>
          </>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button
            disabled={blocked || !selectedSlot}
            loading={rescheduleMutation.isPending}
            onClick={() => rescheduleMutation.mutate()}
          >
            {t('appointments.confirmReschedule')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

interface WaitlistEntryDto {
  id: string;
  doctorId: string;
  visitDate: string;
  status: 'waiting' | 'offered' | 'accepted' | 'expired' | 'cancelled';
  offeredSlotStart: string | null;
  offerExpiresAt: string | null;
  doctor: { specialization: string; user: { name: string } };
  clinic: { name: string; timezone: string };
}

function FeedbackDialog({
  appointment,
  onClose,
}: {
  appointment: MyAppointmentDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [rating, setRating] = React.useState(5);
  const [comment, setComment] = React.useState('');

  React.useEffect(() => {
    if (appointment) {
      setRating(5);
      setComment('');
    }
  }, [appointment]);

  const feedbackMutation = useMutation({
    mutationFn: () =>
      apiFetch('/feedback', {
        method: 'POST',
        body: {
          appointmentId: appointment!.id,
          rating,
          ...(comment.trim() ? { comment: comment.trim() } : {}),
        },
      }),
    onSuccess: () => {
      showToast(t('feedback.submittedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
      onClose();
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  return (
    <Dialog
      open={Boolean(appointment)}
      onClose={onClose}
      title={t('feedback.title')}
      description={appointment?.doctor.user.name}
    >
      <div className="space-y-4">
        <div
          className="flex justify-center gap-2"
          role="radiogroup"
          aria-label={t('feedback.ratingLabel')}
        >
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              onClick={() => setRating(star)}
              aria-label={t('feedback.starAria', { count: star })}
              aria-pressed={rating === star}
              className={`inline-flex h-11 w-11 items-center justify-center rounded-input border ${
                star <= rating
                  ? 'border-amber-400 bg-amber-50 text-amber-600'
                  : 'border-slate-200 bg-surface text-ink-secondary'
              }`}
            >
              <Star className="h-5 w-5" aria-hidden="true" />
            </button>
          ))}
        </div>

        <div className="space-y-1">
          <label htmlFor="feedback-comment" className="text-xs font-semibold text-ink-secondary">
            {t('feedback.commentLabel')}
          </label>
          <Input
            id="feedback-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={500}
            placeholder={t('feedback.commentPlaceholder')}
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button loading={feedbackMutation.isPending} onClick={() => feedbackMutation.mutate()}>
            {t('feedback.submitAction')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function MyAppointments() {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [cancelTarget, setCancelTarget] = React.useState<MyAppointmentDto | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = React.useState<MyAppointmentDto | null>(null);
  const [qrTarget, setQrTarget] = React.useState<MyAppointmentDto | null>(null);
  const [feedbackTarget, setFeedbackTarget] = React.useState<MyAppointmentDto | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['my-appointments'],
    queryFn: () =>
      apiFetch<{ upcoming: MyAppointmentDto[]; past: MyAppointmentDto[] }>('/appointments/mine'),
  });

  const waitlistQuery = useQuery({
    queryKey: ['my-waitlist'],
    queryFn: () => apiFetch<{ entries: WaitlistEntryDto[] }>('/waitlist/mine'),
  });

  const acceptOfferMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/waitlist/${id}/accept`, { method: 'POST' }),
    onSuccess: () => {
      showToast(t('waitlist.acceptedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-waitlist'] });
      void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const leaveWaitlistMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/waitlist/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      showToast(t('waitlist.leftToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-waitlist'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const declineOfferMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/waitlist/${id}/decline`, { method: 'POST' }),
    onSuccess: () => {
      showToast(t('waitlist.declinedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-waitlist'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const activeWaitlist = (waitlistQuery.data?.entries ?? []).filter(
    (w) => w.status === 'waiting' || w.status === 'offered',
  );

  const renderCard = (appt: MyAppointmentDto, isUpcoming: boolean) => {
    const tz = appt.clinic.timezone || 'Asia/Kolkata';
    const canModify = isUpcoming && appt.status === 'booked';

    return (
      <Card key={appt.id}>
        <CardContent className="space-y-3 p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-brand">
                {t('booking.tokenLabel', { token: appt.tokenNo })}
              </p>
              <h3 className="mt-0.5 text-lg font-bold text-ink-primary">{appt.doctor.user.name}</h3>
              <p className="text-sm text-ink-secondary">
                {appt.doctor.specialization} · {appt.clinic.name}
              </p>
            </div>
            <StatusBadge status={appt.status} />
          </div>

          <p className="flex items-center gap-1.5 text-sm font-medium text-ink-primary">
            <Clock className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
            <span>
              {t('booking.dateAtTime', {
                date: formatClinicDate(appt.slotStart, tz, i18n.language),
                time: formatClinicTime(appt.slotStart, tz, i18n.language),
              })}
            </span>
          </p>

          {isUpcoming && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Link
                to={`/live?appointmentId=${appt.id}`}
                className="inline-flex min-h-11 items-center justify-center rounded-input bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover"
              >
                {t('booking.trackLiveToken')}
              </Link>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() => setQrTarget(appt)}
              >
                <QrCode className="h-4 w-4" aria-hidden="true" />
                <span>{t('qr.viewPass')}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() =>
                  downloadAppointmentIcs({
                    id: appt.id,
                    clinicName: appt.clinic.name,
                    doctorName: appt.doctor.user.name,
                    tokenNo: appt.tokenNo,
                    slotStart: appt.slotStart,
                    slotEnd: appt.slotEnd,
                  })
                }
              >
                <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                <span>.ics</span>
              </Button>
              {canModify && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => setRescheduleTarget(appt)}
                  >
                    {t('appointments.rescheduleAction')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11 text-[#B91C1C] hover:bg-red-50"
                    onClick={() => setCancelTarget(appt)}
                  >
                    {t('appointments.cancelAction')}
                  </Button>
                </>
              )}
            </div>
          )}

          {!isUpcoming && appt.status === 'completed' && (
            <div className="pt-1">
              {appt.feedback ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" aria-hidden="true" />
                  <span>{t('feedback.ratedBadge', { rating: appt.feedback.rating })}</span>
                </span>
              ) : (
                <Button variant="outline" size="sm" onClick={() => setFeedbackTarget(appt)}>
                  <Star className="h-4 w-4 text-amber-500" aria-hidden="true" />
                  <span>{t('feedback.rateVisit')}</span>
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <PatientLayout>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-ink-primary">{t('appointments.title')}</h1>

        {isLoading && (
          <div className="space-y-3">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {isError && (
          <ErrorState
            message={error instanceof Error ? error.message : t('appointments.loadError')}
            onRetry={() => void refetch()}
          />
        )}

        {!isLoading && !isError && data && (
          <>
            <section className="space-y-3" aria-labelledby="upcoming-heading">
              <h2
                id="upcoming-heading"
                className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
              >
                {t('appointments.upcoming')}
              </h2>
              {data.upcoming.length === 0 ? (
                <EmptyState
                  title={t('appointments.emptyUpcoming')}
                  icon={<CalendarDays className="h-6 w-6" aria-hidden="true" />}
                  action={
                    <Link
                      to="/book"
                      className="inline-flex min-h-12 items-center rounded-input bg-brand px-5 font-semibold text-white hover:bg-brand-hover"
                    >
                      {t('appointments.bookNow')}
                    </Link>
                  }
                />
              ) : (
                <div className="space-y-3">{data.upcoming.map((a) => renderCard(a, true))}</div>
              )}
            </section>

            {activeWaitlist.length > 0 && (
              <section className="space-y-3" aria-labelledby="waitlist-heading">
                <h2
                  id="waitlist-heading"
                  className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
                >
                  {t('waitlist.activeHeading')}
                </h2>
                <div className="space-y-2.5">
                  {activeWaitlist.map((w) => (
                    <Card key={w.id}>
                      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div>
                          <p className="font-semibold text-ink-primary">{w.doctor.user.name}</p>
                          <p className="text-xs text-ink-secondary">
                            {w.clinic.name} · {w.visitDate} ·{' '}
                            {w.status === 'offered' && w.offeredSlotStart
                              ? t('waitlist.offeredSlotInfo', {
                                  time: formatClinicTime(
                                    w.offeredSlotStart,
                                    w.clinic.timezone,
                                    i18n.language,
                                  ),
                                })
                              : t('waitlist.waitingStatus')}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {w.status === 'offered' && (
                            <>
                              <Button
                                size="sm"
                                loading={acceptOfferMutation.isPending}
                                onClick={() => acceptOfferMutation.mutate(w.id)}
                              >
                                {t('waitlist.acceptOffer')}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={declineOfferMutation.isPending}
                                onClick={() => declineOfferMutation.mutate(w.id)}
                              >
                                {t('waitlist.declineOffer')}
                              </Button>
                            </>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={leaveWaitlistMutation.isPending}
                            onClick={() => leaveWaitlistMutation.mutate(w.id)}
                          >
                            {t('waitlist.leaveAction')}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </section>
            )}

            <section className="space-y-3" aria-labelledby="past-heading">
              <h2
                id="past-heading"
                className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
              >
                {t('appointments.past')}
              </h2>
              {data.past.length === 0 ? (
                <p className="text-sm text-ink-secondary">{t('appointments.emptyPast')}</p>
              ) : (
                <div className="space-y-3">{data.past.map((a) => renderCard(a, false))}</div>
              )}
            </section>
          </>
        )}
      </div>

      <CancelDialog appointment={cancelTarget} onClose={() => setCancelTarget(null)} />
      <RescheduleDialog appointment={rescheduleTarget} onClose={() => setRescheduleTarget(null)} />
      <Dialog
        open={Boolean(qrTarget)}
        onClose={() => setQrTarget(null)}
        title={t('qr.passTitle')}
        description={qrTarget?.clinic.name}
      >
        {qrTarget && <QrPassCard appointmentId={qrTarget.id} timezone={qrTarget.clinic.timezone} />}
      </Dialog>
      <FeedbackDialog appointment={feedbackTarget} onClose={() => setFeedbackTarget(null)} />
    </PatientLayout>
  );
}
