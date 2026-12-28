import { zodResolver } from '@hookform/resolvers/zod';
import { walkInSchema, type WalkInInput } from '@clinicq/shared';
import type { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import { ApiError, apiFetch } from '@/lib/api';
import { formatClinicTime } from '@/lib/date';

interface WalkInPreviewDto {
  doctorId: string;
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  isOverflow: boolean;
}

export function WalkInDialog({
  open,
  onClose,
  doctorId,
  doctorName,
}: {
  open: boolean;
  onClose: () => void;
  doctorId: string;
  doctorName: string;
}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const servicesQuery = useQuery({
    queryKey: ['clinic-services-public', user?.clinicId],
    queryFn: () =>
      apiFetch<{ services: Array<{ id: string; name: string; durationMinutes: number }> }>(
        `/services/clinic/${user!.clinicId!}`,
      ),
    enabled: open && Boolean(user?.clinicId),
  });

  const previewQuery = useQuery({
    queryKey: ['walkin-preview', doctorId],
    queryFn: () =>
      apiFetch<WalkInPreviewDto>(`/walk-ins/preview?doctorId=${encodeURIComponent(doctorId)}`),
    enabled: open && Boolean(doctorId),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.input<typeof walkInSchema>, unknown, WalkInInput>({
    resolver: zodResolver(walkInSchema),
    values: {
      doctorId,
      name: '',
      phone: '',
      allowOverflow: true,
    },
  });

  const mutation = useMutation({
    mutationFn: (data: WalkInInput) =>
      apiFetch<{ appointment: { tokenNo: number }; isOverflow: boolean }>('/walk-ins', {
        method: 'POST',
        body: data,
      }),
    onSuccess: (res) => {
      showToast(t('dashboard.walkInAddedToast', { token: res.appointment.tokenNo }), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', doctorId] });
      reset();
      onClose();
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('dashboard.walkInError'), 'error');
    },
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('dashboard.walkInTitle')}
      description={doctorName}
    >
      <form onSubmit={handleSubmit((vals) => mutation.mutate(vals))} className="space-y-4">
        {previewQuery.data && (
          <div className="rounded-input border border-brand-border bg-brand-soft/60 px-3.5 py-2.5 text-sm font-semibold text-brand">
            {previewQuery.data.isOverflow
              ? t('dashboard.walkInPreviewOverflow', {
                  token: previewQuery.data.tokenNo,
                  time: formatClinicTime(
                    previewQuery.data.slotStart,
                    'Asia/Kolkata',
                    i18n.language,
                  ),
                })
              : t('dashboard.walkInPreviewNext', {
                  token: previewQuery.data.tokenNo,
                  time: formatClinicTime(
                    previewQuery.data.slotStart,
                    'Asia/Kolkata',
                    i18n.language,
                  ),
                })}
          </div>
        )}

        <div>
          <Label htmlFor="walkin-name">{t('auth.nameLabel')}</Label>
          <Input
            id="walkin-name"
            className="mt-1.5"
            placeholder={t('dashboard.patientNamePlaceholder')}
            hasError={Boolean(errors.name)}
            {...register('name')}
          />
          {errors.name && <p className="mt-1 text-sm text-[#B91C1C]">{errors.name.message}</p>}
        </div>

        <div>
          <Label htmlFor="walkin-phone">{t('auth.phoneLabel')}</Label>
          <Input
            id="walkin-phone"
            type="tel"
            className="mt-1.5"
            placeholder={t('auth.phonePlaceholder')}
            hasError={Boolean(errors.phone)}
            {...register('phone')}
          />
          {errors.phone && <p className="mt-1 text-sm text-[#B91C1C]">{errors.phone.message}</p>}
        </div>

        {(servicesQuery.data?.services.length ?? 0) > 0 && (
          <div>
            <Label htmlFor="walkin-service">{t('booking.serviceOptionalLabel')}</Label>
            <select
              id="walkin-service"
              className="mt-1.5 h-11 w-full rounded-input border border-border-strong bg-surface px-3 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-brand"
              {...register('serviceId')}
            >
              <option value="">{t('booking.standardConsultation')}</option>
              {servicesQuery.data!.services.map((svc) => (
                <option key={svc.id} value={svc.id}>
                  {svc.name} ({svc.durationMinutes}m)
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button type="submit" loading={mutation.isPending}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>{t('dashboard.walkIn')}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
