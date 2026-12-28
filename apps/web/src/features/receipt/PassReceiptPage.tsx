import * as React from 'react';
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Printer,
  ShieldAlert,
  Stethoscope,
  User,
  XCircle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiError, apiFetch } from '@/lib/api';
import { formatClinicDate, formatClinicTime } from '@/lib/date';
import type { AppointmentStatus } from '@clinicq/shared';

interface PublicReceiptDto {
  refCode: string;
  tokenNo: number;
  status: AppointmentStatus;
  visitDate: string;
  slotStart: string;
  slotEnd: string;
  expiresAt: string;
  clinic: {
    name: string;
    address: string;
    phone: string;
    timezone: string;
  };
  doctor: {
    name: string;
    specialization: string;
    roomLabel: string | null;
  };
  service: {
    name: string;
    durationMinutes: number;
  } | null;
  patient: {
    maskedName: string;
    maskedPhone: string;
  };
}

type ReceiptState =
  | { kind: 'loading' }
  | { kind: 'valid'; receipt: PublicReceiptDto }
  | { kind: 'expired'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

export function PassReceiptPage() {
  const { i18n } = useTranslation();
  const [state, setState] = React.useState<ReceiptState>({ kind: 'loading' });

  const loadReceipt = React.useCallback(async () => {
    const rawHash = window.location.hash.replace(/^#/, '').trim();
    const token = rawHash ? decodeURIComponent(rawHash) : '';
    if (!token) {
      setState({ kind: 'missing' });
      return;
    }

    setState({ kind: 'loading' });
    try {
      const res = await apiFetch<{ receipt: PublicReceiptDto }>('/appointments/receipt', {
        method: 'POST',
        body: { token },
        skipAuthRefresh: true,
      });
      setState({ kind: 'valid', receipt: res.receipt });
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) {
        setState({ kind: 'expired', message: err.message });
      } else if (err instanceof ApiError && (err.status === 401 || err.status === 400)) {
        setState({ kind: 'invalid', message: err.message });
      } else {
        setState({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Unable to verify pass right now.',
        });
      }
    }
  }, []);

  React.useEffect(() => {
    void loadReceipt();
    const onHash = () => void loadReceipt();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [loadReceipt]);

  const statusBanner = (status: AppointmentStatus) => {
    if (status === 'cancelled') {
      return (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-input border border-red-200 bg-red-50 p-3 text-sm font-medium text-[#B91C1C]"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This appointment has been cancelled and is no longer valid for check-in.</span>
        </div>
      );
    }
    if (status === 'completed') {
      return (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-input border border-green-200 bg-green-50 p-3 text-sm font-medium text-green-800"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This consultation has been completed. Thank you for visiting ClinicQ.</span>
        </div>
      );
    }
    if (status === 'no_show') {
      return (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-input border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>This appointment was marked as a no-show. Please contact reception for help.</span>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="bg-clinic-mesh min-h-screen px-4 py-8 print:bg-white print:p-0">
      <div className="mx-auto max-w-md space-y-5">
        <div className="flex items-center justify-between print:hidden">
          <Link to="/book" aria-label="ClinicQ Home">
            <ClinicQLogo size="sm" />
          </Link>
          <Link to="/book" className="text-xs font-semibold text-brand hover:underline">
            Book another visit
          </Link>
        </div>

        <Card className="overflow-hidden border-brand-border shadow-elevated print:border-slate-900 print:shadow-none">
          <div className="h-1.5 w-full bg-brand" aria-hidden="true" />
          <CardContent className="space-y-5 p-6">
            {state.kind === 'loading' && (
              <p className="py-8 text-center text-sm font-medium text-ink-secondary">
                Verifying your signed appointment pass...
              </p>
            )}

            {state.kind === 'missing' && (
              <div className="space-y-3 py-4 text-center">
                <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
                <h1 className="text-lg font-bold text-ink-primary">No Pass Token Found</h1>
                <p className="text-sm text-ink-secondary">
                  Please scan the QR code from your ClinicQ booking confirmation or appointment pass.
                </p>
              </div>
            )}

            {state.kind === 'expired' && (
              <div role="alert" className="space-y-3 py-4 text-center">
                <AlertTriangle className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
                <h1 className="text-lg font-bold text-ink-primary">QR Pass Expired</h1>
                <p className="text-sm text-ink-secondary">{state.message}</p>
              </div>
            )}

            {state.kind === 'invalid' && (
              <div role="alert" className="space-y-3 py-4 text-center">
                <ShieldAlert className="mx-auto h-10 w-10 text-[#B91C1C]" aria-hidden="true" />
                <h1 className="text-lg font-bold text-[#B91C1C]">Invalid or Tampered Pass</h1>
                <p className="text-sm text-ink-secondary">{state.message}</p>
              </div>
            )}

            {state.kind === 'error' && (
              <div role="alert" className="space-y-3 py-4 text-center">
                <AlertTriangle className="mx-auto h-10 w-10 text-[#B91C1C]" aria-hidden="true" />
                <h1 className="text-lg font-bold text-ink-primary">Could Not Verify Pass</h1>
                <p className="text-sm text-ink-secondary">{state.message}</p>
                <Button type="button" variant="outline" onClick={() => void loadReceipt()}>
                  Try again
                </Button>
              </div>
            )}

            {state.kind === 'valid' && (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-brand">
                      Verified Appointment Receipt
                    </p>
                    <h1 className="mt-0.5 font-mono text-lg font-extrabold text-ink-primary">
                      {state.receipt.refCode}
                    </h1>
                  </div>
                  <StatusBadge status={state.receipt.status} />
                </div>

                {statusBanner(state.receipt.status)}

                <div className="rounded-card border-2 border-dashed border-brand-border bg-brand-soft/40 py-4 text-center">
                  <p className="text-xs font-bold uppercase tracking-wider text-brand">
                    Token Number
                  </p>
                  <p className="mt-0.5 text-5xl font-extrabold tabular-nums text-brand">
                    #{state.receipt.tokenNo}
                  </p>
                </div>

                <dl className="space-y-3 text-sm">
                  <div className="flex items-start gap-2.5">
                    <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-ink-secondary">Clinic</dt>
                      <dd className="font-semibold text-ink-primary">{state.receipt.clinic.name}</dd>
                      <dd className="text-xs text-ink-secondary">{state.receipt.clinic.address}</dd>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <Stethoscope className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-ink-secondary">Doctor</dt>
                      <dd className="font-semibold text-ink-primary">
                        {state.receipt.doctor.name}
                      </dd>
                      <dd className="text-xs text-ink-secondary">
                        {state.receipt.doctor.specialization}
                        {state.receipt.doctor.roomLabel
                          ? ` · ${state.receipt.doctor.roomLabel}`
                          : ''}
                      </dd>
                    </div>
                  </div>

                  {state.receipt.service && (
                    <div className="flex items-start gap-2.5">
                      <Clock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                      <div>
                        <dt className="text-xs text-ink-secondary">Service</dt>
                        <dd className="font-semibold text-ink-primary">
                          {state.receipt.service.name} ({state.receipt.service.durationMinutes} min)
                        </dd>
                      </div>
                    </div>
                  )}

                  <div className="flex items-start gap-2.5">
                    <CalendarDays
                      className="mt-0.5 h-4 w-4 shrink-0 text-brand"
                      aria-hidden="true"
                    />
                    <div>
                      <dt className="text-xs text-ink-secondary">Date & Time</dt>
                      <dd className="font-semibold text-ink-primary">
                        {formatClinicDate(
                          state.receipt.slotStart,
                          state.receipt.clinic.timezone,
                          i18n.language,
                        )}{' '}
                        ·{' '}
                        {formatClinicTime(
                          state.receipt.slotStart,
                          state.receipt.clinic.timezone,
                          i18n.language,
                        )}
                      </dd>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <User className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                    <div>
                      <dt className="text-xs text-ink-secondary">Patient (masked for privacy)</dt>
                      <dd className="font-semibold text-ink-primary">
                        {state.receipt.patient.maskedName}
                      </dd>
                      <dd className="text-xs text-ink-secondary">
                        {state.receipt.patient.maskedPhone}
                      </dd>
                    </div>
                  </div>
                </dl>

                <p className="rounded-input bg-muted px-3 py-2 text-[11px] text-ink-secondary">
                  This receipt contains appointment scheduling details only — no medical records or
                  clinical information.
                </p>

                <div className="flex gap-2 print:hidden">
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    onClick={() => window.print()}
                  >
                    <Printer className="h-4 w-4" aria-hidden="true" />
                    <span>Print / Save as PDF</span>
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
