import * as React from 'react';
import { CalendarPlus, CheckCircle2, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { QrPassCard } from '@/components/common/QrPassCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { formatClinicDate, formatClinicTime } from '@/lib/date';
import { downloadAppointmentIcs } from '@/lib/ics';
import type { SlotItemDto } from './SlotGrid';

export interface BookedAppointmentDto {
  id: string;
  doctorId: string;
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  status: string;
  doctor: {
    user: { name: string };
  };
  clinic: {
    id: string;
    name: string;
    timezone: string;
    slug: string;
  };
}

export function ConfirmSheet({
  open,
  onClose,
  slot,
  doctorName,
  clinicName,
  timezone = 'Asia/Kolkata',
  isSubmitting,
  errorMessage,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  slot: SlotItemDto | null;
  doctorName: string;
  clinicName: string;
  timezone?: string;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onConfirm: (idempotencyKey: string) => void;
}) {
  const { t, i18n } = useTranslation();
  // Generate idempotency key once per booking sheet attempt
  const idempotencyKeyRef = React.useRef<string>('');

  React.useEffect(() => {
    if (open && slot) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }
  }, [open, slot?.slotStart]);

  if (!slot) return null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('booking.confirmTitle')}
      description={clinicName}
    >
      <div className="space-y-4">
        <div className="space-y-2 rounded-card bg-muted p-4 text-sm">
          <div className="flex justify-between gap-2">
            <span className="text-ink-secondary">{t('booking.confirmDoctor')}</span>
            <span className="font-semibold text-ink-primary">{doctorName}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-ink-secondary">{t('booking.confirmTime')}</span>
            <span className="font-semibold text-ink-primary">
              {formatClinicDate(slot.slotStart, timezone, i18n.language)} ·{' '}
              {formatClinicTime(slot.slotStart, timezone, i18n.language)}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-ink-secondary">{t('booking.confirmToken')}</span>
            <span className="font-bold text-brand">#{slot.tokenNo}</span>
          </div>
        </div>

        {errorMessage && (
          <p
            role="alert"
            className="rounded-input border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-[#B91C1C]"
          >
            {errorMessage}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
            {t('app.cancel')}
          </Button>
          <Button loading={isSubmitting} onClick={() => onConfirm(idempotencyKeyRef.current)}>
            {isSubmitting ? t('booking.confirming') : t('booking.confirmButton')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function TokenCard({
  appointment,
  onBookAnother,
}: {
  appointment: BookedAppointmentDto;
  onBookAnother?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const tz = appointment.clinic.timezone || 'Asia/Kolkata';

  return (
    <Card className="overflow-hidden border-brand-border shadow-elevated">
      <div className="h-1.5 w-full bg-brand" aria-hidden="true" />
      <CardContent className="space-y-5 p-6 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-soft text-brand">
          <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-ink-primary">{t('booking.confirmedTitle')}</h2>
          <p className="mt-1 text-sm font-medium text-ink-secondary">{appointment.clinic.name}</p>
        </div>

        <div className="rounded-card border-2 border-dashed border-brand-border bg-brand-soft/60 py-5">
          <p className="text-xs font-bold uppercase tracking-wider text-brand">
            {t('tracking.yourToken')}
          </p>
          <p className="mt-1 text-5xl font-extrabold tabular-nums text-brand">
            #{appointment.tokenNo}
          </p>
        </div>

        <div className="space-y-1.5 text-sm">
          <p className="font-bold text-ink-primary">{appointment.doctor.user.name}</p>
          <p className="flex items-center justify-center gap-1.5 text-ink-secondary">
            <Clock className="h-4 w-4" aria-hidden="true" />
            <span>
              {t('booking.dateAtTime', {
                date: formatClinicDate(appointment.slotStart, tz, i18n.language),
                time: formatClinicTime(appointment.slotStart, tz, i18n.language),
              })}
            </span>
          </p>
        </div>

        <QrPassCard appointmentId={appointment.id} timezone={tz} />

        <div className="flex flex-col gap-2.5 pt-2">
          <Link
            to={`/live?appointmentId=${appointment.id}`}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-input bg-brand px-4 font-semibold text-white hover:bg-brand-hover"
          >
            {t('booking.trackLiveToken')}
          </Link>

          <Button
            variant="outline"
            className="w-full"
            onClick={() =>
              downloadAppointmentIcs({
                id: appointment.id,
                clinicName: appointment.clinic.name,
                doctorName: appointment.doctor.user.name,
                tokenNo: appointment.tokenNo,
                slotStart: appointment.slotStart,
                slotEnd: appointment.slotEnd,
              })
            }
          >
            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
            <span>{t('booking.addToCalendar')}</span>
          </Button>

          {onBookAnother && (
            <Button variant="ghost" className="w-full" onClick={onBookAnother}>
              {t('booking.bookAnother')}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
