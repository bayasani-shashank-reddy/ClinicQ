import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Download, Printer, QrCode } from 'lucide-react';
import QRCode from 'qrcode';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api';
import { formatClinicDate, formatClinicTime } from '@/lib/date';

interface AppointmentPassDto {
  appointmentId: string;
  refCode: string;
  qrToken: string;
  qrUrl?: string;
  expiresAt?: string;
  tokenNo: number;
  status: string;
  slotStart: string;
  clinicName: string;
  doctorName: string;
  patientName: string;
}

export function QrPassCard({
  appointmentId,
  timezone = 'Asia/Kolkata',
}: {
  appointmentId: string;
  timezone?: string;
}) {
  const { t, i18n } = useTranslation();
  const [copiedField, setCopiedField] = React.useState<'ref' | 'qr' | null>(null);
  const [qrDataUrl, setQrDataUrl] = React.useState<string | null>(null);

  const passQuery = useQuery({
    queryKey: ['appointment-pass', appointmentId],
    queryFn: () => apiFetch<AppointmentPassDto>(`/appointments/${appointmentId}/pass`),
    enabled: Boolean(appointmentId),
    staleTime: 60_000,
  });

  const qrPayload =
    passQuery.data?.qrUrl ||
    (passQuery.data?.qrToken && typeof window !== 'undefined'
      ? `${window.location.origin}/pass#${encodeURIComponent(passQuery.data.qrToken)}`
      : passQuery.data?.qrToken ?? '');

  React.useEffect(() => {
    let cancelled = false;
    if (!qrPayload) {
      setQrDataUrl(null);
      return;
    }

    void QRCode.toDataURL(qrPayload, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });

    return () => {
      cancelled = true;
    };
  }, [qrPayload]);

  if (passQuery.isLoading) {
    return (
      <div className="rounded-card border border-slate-200 bg-slate-50 p-4 text-center text-sm text-ink-secondary">
        {t('app.loading')}
      </div>
    );
  }

  if (passQuery.isError || !passQuery.data) {
    return <ErrorState message={t('qr.passLoadError')} onRetry={() => void passQuery.refetch()} />;
  }

  const pass = passQuery.data;

  const copyValue = async (value: string, field: 'ref' | 'qr') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = `clinicq-pass-${pass.refCode}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-3 rounded-card border border-brand-border bg-white p-4 text-center print:border-slate-900">
      <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-brand">
        <span className="inline-flex items-center gap-1.5">
          <QrCode className="h-4 w-4" aria-hidden="true" />
          <span>{t('qr.passTitle')}</span>
        </span>
        <span className="rounded-full bg-brand-soft px-2.5 py-0.5 font-mono text-xs font-bold text-brand">
          {pass.refCode}
        </span>
      </div>

      <div className="flex justify-center">
        <div className="rounded-input border border-slate-200 bg-white p-2.5 shadow-sm">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={t('qr.ariaLabel', { refCode: pass.refCode, token: pass.tokenNo })}
              className="h-40 w-40 object-contain sm:h-44 sm:w-44"
            />
          ) : (
            <div
              role="img"
              aria-label={t('qr.ariaLabel', { refCode: pass.refCode, token: pass.tokenNo })}
              className="flex h-40 w-40 items-center justify-center bg-slate-50 font-mono text-xs text-ink-secondary"
            >
              {pass.refCode}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-0.5 text-xs text-ink-secondary">
        <p className="font-semibold text-ink-primary">
          #{pass.tokenNo} · {pass.doctorName}
        </p>
        <p>
          {formatClinicDate(pass.slotStart, timezone, i18n.language)} ·{' '}
          {formatClinicTime(pass.slotStart, timezone, i18n.language)}
        </p>
        {pass.expiresAt && (
          <p className="text-[11px] text-ink-secondary">
            {t('qr.expiresAt', {
              time: formatClinicTime(pass.expiresAt, timezone, i18n.language),
            })}
          </p>
        )}
      </div>

      <div className="flex flex-wrap justify-center gap-2 print:hidden">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void copyValue(pass.refCode, 'ref')}
        >
          {copiedField === 'ref' ? (
            <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{copiedField === 'ref' ? t('qr.copied') : pass.refCode}</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void copyValue(pass.qrToken, 'qr')}
        >
          {copiedField === 'qr' ? (
            <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{copiedField === 'qr' ? t('qr.copied') : t('qr.copyToken')}</span>
        </Button>

        {qrDataUrl && (
          <Button type="button" variant="outline" size="sm" onClick={handleDownloadQr}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('qr.downloadPass')}</span>
          </Button>
        )}

        <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>
          <Printer className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('qr.printTicket')}</span>
        </Button>
      </div>
    </div>
  );
}
