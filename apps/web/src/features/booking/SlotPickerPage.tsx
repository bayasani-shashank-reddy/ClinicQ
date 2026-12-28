import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Button } from '@/components/ui/button';
import { SlotGridSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import { ApiError, apiFetch } from '@/lib/api';
import { getNextNDaysInTimezone } from '@/lib/date';
import { ConfirmSheet, TokenCard, type BookedAppointmentDto } from './ConfirmSheet';
import type { PublicDoctorDto } from './DoctorList';
import { DateStrip, SlotGrid, type SlotItemDto } from './SlotGrid';

export function SlotPickerPage() {
  const { clinicId = '', doctorId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const { user } = useAuth();

  const navState = (location.state ?? {}) as {
    clinic?: { id: string; name: string; timezone: string };
    doctor?: PublicDoctorDto;
  };

  const clinicsDoctorsQuery = useQuery({
    queryKey: ['clinic-doctors', clinicId],
    queryFn: () =>
      apiFetch<{
        clinic: { id: string; name: string; timezone: string; slug: string };
        doctors: PublicDoctorDto[];
      }>(`/clinics/${clinicId}/doctors`),
    enabled: Boolean(clinicId) && (!navState.doctor || !navState.clinic),
  });

  const clinic = navState.clinic ?? clinicsDoctorsQuery.data?.clinic;
  const doctor =
    navState.doctor ?? clinicsDoctorsQuery.data?.doctors.find((d) => d.id === doctorId);
  const timezone = clinic?.timezone ?? 'Asia/Kolkata';

  const defaultDate = React.useMemo(
    () => getNextNDaysInTimezone(1, timezone, i18n.language)[0]!.dateStr,
    [timezone, i18n.language],
  );
  const [selectedDate, setSelectedDate] = React.useState(defaultDate);
  const [selectedSlot, setSelectedSlot] = React.useState<SlotItemDto | null>(null);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [conflictMsg, setConflictMsg] = React.useState<string | null>(null);
  const [confirmedAppt, setConfirmedAppt] = React.useState<BookedAppointmentDto | null>(null);
  const [selectedServiceId, setSelectedServiceId] = React.useState<string>('');

  const servicesQuery = useQuery({
    queryKey: ['clinic-services-public', clinicId],
    queryFn: () =>
      apiFetch<{
        services: Array<{ id: string; name: string; durationMinutes: number }>;
      }>(`/services/clinic/${clinicId}`),
    enabled: Boolean(clinicId),
  });

  const joinWaitlistMutation = useMutation({
    mutationFn: () =>
      apiFetch('/waitlist', {
        method: 'POST',
        body: {
          doctorId,
          visitDate: selectedDate,
          ...(selectedServiceId ? { serviceId: selectedServiceId } : {}),
        },
      }),
    onSuccess: () => {
      showToast(t('waitlist.joinedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-waitlist'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const slotsQuery = useQuery({
    queryKey: ['doctor-slots', doctorId, selectedDate],
    queryFn: () =>
      apiFetch<{
        doctorId: string;
        date: string;
        timezone: string;
        slotMinutes: number;
        slots: SlotItemDto[];
      }>(`/doctors/${doctorId}/slots?date=${selectedDate}`),
    enabled: Boolean(doctorId),
    refetchInterval: 30_000,
  });

  const bookMutation = useMutation({
    mutationFn: async ({
      slotStart,
      idempotencyKey,
    }: {
      slotStart: string;
      idempotencyKey: string;
    }) => {
      return apiFetch<{ appointment: BookedAppointmentDto }>('/appointments', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          doctorId,
          slotStart,
          ...(selectedServiceId ? { serviceId: selectedServiceId } : {}),
        },
      });
    },
    onSuccess: (res) => {
      setSheetOpen(false);
      setConflictMsg(null);
      setConfirmedAppt(res.appointment);
      showToast(t('booking.tokenLabel', { token: res.appointment.tokenNo }), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-slots', doctorId, selectedDate] });
      void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        // Keep patient on the same screen and refresh the slot grid immediately
        setConflictMsg(t('booking.slotTaken'));
        setSheetOpen(false);
        setSelectedSlot(null);
        showToast(t('booking.slotTaken'), 'error');
        void slotsQuery.refetch();
      } else {
        setConflictMsg(err instanceof Error ? err.message : t('booking.bookingFailed'));
      }
    },
  });

  const handleSelectSlot = (slot: SlotItemDto) => {
    setConflictMsg(null);
    if (!user) {
      showToast(t('booking.signInToBook'), 'info');
      void navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`);
      return;
    }
    setSelectedSlot(slot);
    setSheetOpen(true);

    // Optional Redis soft hold (best-effort; never blocks booking if offline/Redis down)
    void apiFetch('/slots/hold', {
      method: 'POST',
      body: { doctorId, slotStart: slot.slotStart },
    }).catch(() => undefined);
  };

  if (confirmedAppt) {
    return (
      <PatientLayout>
        <TokenCard
          appointment={confirmedAppt}
          onBookAnother={() => {
            setConfirmedAppt(null);
            setSelectedSlot(null);
          }}
        />
      </PatientLayout>
    );
  }

  return (
    <PatientLayout>
      <div className="space-y-5">
        <Link
          to={`/book/${clinicId}`}
          className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{t('app.back')}</span>
        </Link>

        <div>
          <h1 className="text-2xl font-bold text-ink-primary">
            {doctor?.name ?? t('booking.selectSlotFallback')}
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            {doctor?.specialization ? `${doctor.specialization} · ` : ''}
            {clinic?.name ?? ''}
          </p>
        </div>

        {conflictMsg && (
          <div
            role="alert"
            className="rounded-card border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-[#B91C1C]"
          >
            {conflictMsg}
          </div>
        )}

        <section aria-labelledby="choose-date-heading" className="space-y-2.5">
          {(servicesQuery.data?.services.length ?? 0) > 0 && (
            <div className="mb-3 space-y-1">
              <label htmlFor="service-select" className="text-xs font-semibold text-ink-secondary">
                {t('booking.consultationService')}
              </label>
              <select
                id="service-select"
                value={selectedServiceId}
                onChange={(e) => setSelectedServiceId(e.target.value)}
                className="h-11 w-full rounded-input border border-slate-300 bg-surface px-3 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-brand"
              >
                <option value="">{t('booking.serviceDefault')}</option>
                {servicesQuery.data!.services.map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    {svc.name} ({svc.durationMinutes}m)
                  </option>
                ))}
              </select>
            </div>
          )}
          <h2
            id="choose-date-heading"
            className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
          >
            {t('booking.chooseDate')}
          </h2>
          <DateStrip
            selectedDate={selectedDate}
            onSelectDate={(d) => {
              setSelectedDate(d);
              setSelectedSlot(null);
              setConflictMsg(null);
            }}
            timezone={timezone}
          />
        </section>

        <section aria-labelledby="choose-slot-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2
              id="choose-slot-heading"
              className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
            >
              {t('booking.chooseSlot')}
            </h2>
            <button
              type="button"
              onClick={() => void slotsQuery.refetch()}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
            >
              <RefreshCw
                className={slotsQuery.isFetching ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
                aria-hidden="true"
              />
              <span>{t('app.refresh')}</span>
            </button>
          </div>

          {slotsQuery.isLoading && <SlotGridSkeleton />}

          {slotsQuery.isError && (
            <ErrorState
              message={
                slotsQuery.error instanceof Error
                  ? slotsQuery.error.message
                  : t('booking.loadSlotsError')
              }
              onRetry={() => void slotsQuery.refetch()}
            />
          )}

          {!slotsQuery.isLoading && !slotsQuery.isError && slotsQuery.data && (
            <>
              <SlotGrid
                slots={slotsQuery.data.slots}
                timezone={slotsQuery.data.timezone}
                selectedSlotStart={selectedSlot?.slotStart ?? null}
                onSelectSlot={handleSelectSlot}
              />
              {user?.role === 'patient' && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-slate-200 bg-surface p-4">
                  <div className="text-sm">
                    <p className="font-semibold text-ink-primary">{t('waitlist.joinTitle')}</p>
                    <p className="text-xs text-ink-secondary">{t('waitlist.joinDescription')}</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={joinWaitlistMutation.isPending}
                    onClick={() => joinWaitlistMutation.mutate()}
                  >
                    {t('waitlist.joinButton')}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          if (selectedSlot) {
            void apiFetch('/slots/hold', {
              method: 'DELETE',
              body: { doctorId, slotStart: selectedSlot.slotStart },
            }).catch(() => undefined);
          }
        }}
        slot={selectedSlot}
        doctorName={doctor?.name ?? t('booking.confirmDoctor')}
        clinicName={clinic?.name ?? t('booking.clinicFallback')}
        timezone={timezone}
        isSubmitting={bookMutation.isPending}
        errorMessage={conflictMsg}
        onConfirm={(idempotencyKey) => {
          if (!selectedSlot) return;
          bookMutation.mutate({ slotStart: selectedSlot.slotStart, idempotencyKey });
        }}
      />
    </PatientLayout>
  );
}
