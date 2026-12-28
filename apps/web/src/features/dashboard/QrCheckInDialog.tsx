import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import jsQR from 'jsqr';
import { Camera, CameraOff, Search, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';
import { formatClinicTime } from '@/lib/date';
import type { AppointmentStatus } from '@clinicq/shared';

interface LookupAppointmentDto {
  id: string;
  tokenNo: number;
  refCode: string | null;
  status: AppointmentStatus;
  slotStart: string;
  patient: { name: string; phone: string };
  doctor: { user: { name: string } };
  clinic: { timezone: string };
}

export function QrCheckInDialog({
  open,
  onClose,
  doctorId,
}: {
  open: boolean;
  onClose: () => void;
  doctorId: string;
}) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [checkInCode, setCheckInCode] = React.useState('');
  const [cameraActive, setCameraActive] = React.useState(false);
  const [scanError, setScanError] = React.useState<string | null>(null);
  const [previewAppt, setPreviewAppt] = React.useState<LookupAppointmentDto | null>(null);

  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const rafRef = React.useRef<number | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const stopCamera = React.useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  React.useEffect(() => {
    if (!open) {
      stopCamera();
      setScanError(null);
      setPreviewAppt(null);
      setCheckInCode('');
    }
    return () => {
      stopCamera();
    };
  }, [open, stopCamera]);

  const startCamera = async () => {
    setScanError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setScanError(t('qr.cameraUnsupported'));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      window.requestAnimationFrame(() => {
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play();

        const scanFrame = () => {
          if (!streamRef.current || !videoRef.current) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const canvas = canvasRef.current ?? document.createElement('canvas');
            canvasRef.current = canvas;
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
              const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'dontInvert',
              });
              if (decoded?.data) {
                setCheckInCode(decoded.data.trim());
                stopCamera();
                showToast(t('qr.qrScannedToast'), 'success');
                return;
              }
            }
          }
          rafRef.current = window.requestAnimationFrame(scanFrame);
        };

        rafRef.current = window.requestAnimationFrame(scanFrame);
      });
    } catch {
      stopCamera();
      setScanError(t('qr.cameraError'));
    }
  };

  const handleUploadQrImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanError(null);

    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Image decode failed'));
        img.src = url;
      });
      URL.revokeObjectURL(url);

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setScanError(t('qr.decodeError'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(imageData.data, imageData.width, imageData.height);
      if (!decoded?.data) {
        setScanError(t('qr.decodeError'));
        return;
      }
      setCheckInCode(decoded.data.trim());
      showToast(t('qr.qrScannedToast'), 'success');
    } catch {
      setScanError(t('qr.decodeError'));
    }
  };

  const lookupMutation = useMutation({
    mutationFn: (ref: string) =>
      apiFetch<{ appointment: LookupAppointmentDto }>(
        `/appointments/lookup?ref=${encodeURIComponent(ref)}`,
      ),
    onSuccess: (res) => {
      setScanError(null);
      setPreviewAppt(res.appointment);
    },
    onError: (err) => {
      setPreviewAppt(null);
      setScanError(err instanceof ApiError ? err.message : t('app.retry'));
    },
  });

  const checkInMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ appointment: { tokenNo: number; patient?: { name: string } } }>(
        '/queue/check-in-by-code',
        {
          method: 'POST',
          body: { code: checkInCode.trim() },
        },
      ),
    onSuccess: (res) => {
      setCheckInCode('');
      setPreviewAppt(null);
      setScanError(null);
      stopCamera();
      showToast(t('qr.checkedInSuccess', { token: res.appointment.tokenNo }), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', doctorId] });
      onClose();
    },
    onError: (err) => {
      const msg = err instanceof ApiError ? err.message : t('app.retry');
      setScanError(msg);
      showToast(msg, 'error');
    },
  });

  const looksLikeRefCode = /^CQ-[A-Z0-9]+$/i.test(checkInCode.trim());

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('qr.staffCheckInTitle')}
      description={t('qr.staffCheckInDesc')}
      className="max-w-lg"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={cameraActive ? 'danger' : 'outline'}
            size="sm"
            onClick={() => (cameraActive ? stopCamera() : void startCamera())}
          >
            {cameraActive ? (
              <CameraOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Camera className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{cameraActive ? t('qr.stopCamera') : t('qr.cameraScan')}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>{t('qr.uploadImage')}</span>
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleUploadQrImage(e)}
          />
        </div>

        {cameraActive && (
          <div className="overflow-hidden rounded-card border border-brand-border bg-slate-950">
            <video ref={videoRef} playsInline muted className="aspect-video w-full object-cover" />
          </div>
        )}

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (checkInCode.trim()) checkInMutation.mutate();
          }}
        >
          <div className="flex gap-2">
            <Input
              value={checkInCode}
              onChange={(e) => {
                setCheckInCode(e.target.value);
                setPreviewAppt(null);
                setScanError(null);
              }}
              placeholder="CQ-XXXXXX or v2...."
              aria-label={t('qr.staffCheckInTitle')}
              required
            />
            {looksLikeRefCode && (
              <Button
                type="button"
                variant="outline"
                loading={lookupMutation.isPending}
                onClick={() => lookupMutation.mutate(checkInCode.trim())}
                aria-label={t('qr.lookupRef')}
              >
                <Search className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </div>

          {previewAppt && (
            <div className="flex items-center justify-between gap-3 rounded-input border border-brand-border bg-brand-soft/40 p-3 text-xs">
              <div>
                <p className="font-bold text-ink-primary">
                  #{previewAppt.tokenNo} · {previewAppt.patient.name}
                </p>
                <p className="text-ink-secondary">
                  {previewAppt.doctor.user.name} ·{' '}
                  {formatClinicTime(
                    previewAppt.slotStart,
                    previewAppt.clinic.timezone,
                    i18n.language,
                  )}
                </p>
              </div>
              <StatusBadge status={previewAppt.status} />
            </div>
          )}

          {scanError && (
            <p
              role="alert"
              className="rounded-input border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]"
            >
              {scanError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('app.cancel')}
            </Button>
            <Button type="submit" loading={checkInMutation.isPending}>
              {t('dashboard.checkIn')}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
