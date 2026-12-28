import * as React from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { createDoctorSchema, type CreateDoctorInput } from '@clinicq/shared';
import type { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Stethoscope } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

interface AdminDoctorDto {
  id: string;
  name: string;
  email: string | null;
  phone: string;
  specialization: string;
  roomLabel: string | null;
  slotMinutes: number;
  avgConsultMinutes: number;
  isActive: boolean;
}

export function DoctorsPage() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [createOpen, setCreateOpen] = React.useState(false);
  const [editTarget, setEditTarget] = React.useState<AdminDoctorDto | null>(null);
  const [editSpec, setEditSpec] = React.useState('');
  const [editRoomLabel, setEditRoomLabel] = React.useState('');
  const [editSlotMin, setEditSlotMin] = React.useState(15);
  const [editActive, setEditActive] = React.useState(true);

  const doctorsQuery = useQuery({
    queryKey: ['admin-doctors'],
    queryFn: () => apiFetch<{ doctors: AdminDoctorDto[] }>('/doctors'),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.input<typeof createDoctorSchema>, unknown, CreateDoctorInput>({
    resolver: zodResolver(createDoctorSchema),
    defaultValues: { slotMinutes: 15, avgConsultMinutes: 10 },
  });

  const createMutation = useMutation({
    mutationFn: (data: CreateDoctorInput) => apiFetch('/doctors', { method: 'POST', body: data }),
    onSuccess: () => {
      showToast(t('admin.doctorCreatedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
      reset();
      setCreateOpen(false);
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('admin.doctorCreateError'), 'error');
    },
  });

  const updateMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/doctors/${editTarget!.id}`, {
        method: 'PATCH',
        body: {
          specialization: editSpec,
          roomLabel: editRoomLabel.trim() || null,
          slotMinutes: editSlotMin,
          isActive: editActive,
        },
      }),
    onSuccess: () => {
      showToast(t('admin.doctorUpdatedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
      setEditTarget(null);
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('admin.doctorUpdateError'), 'error');
    },
  });

  return (
    <StaffLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-ink-primary">{t('admin.doctorsTitle')}</h1>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t('admin.addDoctor')}</span>
          </Button>
        </div>

        {doctorsQuery.isLoading && <CardSkeleton />}
        {doctorsQuery.isError && (
          <ErrorState
            message={
              doctorsQuery.error instanceof Error
                ? doctorsQuery.error.message
                : t('booking.loadDoctorsError')
            }
            onRetry={() => void doctorsQuery.refetch()}
          />
        )}

        <div className="grid gap-4 md:grid-cols-2">
          {doctorsQuery.data?.doctors.map((doc) => (
            <Card key={doc.id}>
              <CardContent className="flex items-start justify-between gap-3 p-5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-ink-primary">{doc.name}</h2>
                    {!doc.isActive && (
                      <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-semibold text-ink-secondary">
                        {t('admin.inactive')}
                      </span>
                    )}
                  </div>
                  <p className="flex items-center gap-1.5 text-sm font-medium text-brand">
                    <Stethoscope className="h-4 w-4" aria-hidden="true" />
                    <span>{doc.specialization}</span>
                  </p>
                  <p className="text-xs text-ink-secondary">
                    {doc.email}
                    {doc.roomLabel ? ` · ${doc.roomLabel}` : ''} ·{' '}
                    {t('admin.slotMinutesSummary', { minutes: doc.slotMinutes })}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditTarget(doc);
                    setEditSpec(doc.specialization);
                    setEditRoomLabel(doc.roomLabel ?? '');
                    setEditSlotMin(doc.slotMinutes);
                    setEditActive(doc.isActive);
                  }}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  <span>{t('admin.editAction')}</span>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} title={t('admin.addDoctor')}>
        <form
          onSubmit={handleSubmit((d) => createMutation.mutate(d))}
          noValidate
          className="space-y-3.5"
        >
          <div>
            <Label htmlFor="doc-name">{t('admin.doctorNameLabel')}</Label>
            <Input
              id="doc-name"
              className="mt-1"
              hasError={Boolean(errors.name)}
              {...register('name')}
            />
            {errors.name && <p className="mt-1 text-xs text-[#B91C1C]">{errors.name.message}</p>}
          </div>
          <div>
            <Label htmlFor="doc-email">{t('admin.loginEmailLabel')}</Label>
            <Input
              id="doc-email"
              type="email"
              className="mt-1"
              hasError={Boolean(errors.email)}
              {...register('email')}
            />
            {errors.email && <p className="mt-1 text-xs text-[#B91C1C]">{errors.email.message}</p>}
          </div>
          <div>
            <Label htmlFor="doc-phone">{t('auth.phoneLabel')}</Label>
            <Input
              id="doc-phone"
              type="tel"
              className="mt-1"
              hasError={Boolean(errors.phone)}
              {...register('phone')}
            />
            {errors.phone && <p className="mt-1 text-xs text-[#B91C1C]">{errors.phone.message}</p>}
          </div>
          <div>
            <Label htmlFor="doc-pass">{t('admin.initialPasswordLabel')}</Label>
            <Input
              id="doc-pass"
              type="password"
              className="mt-1"
              hasError={Boolean(errors.password)}
              {...register('password')}
            />
            {errors.password && (
              <p className="mt-1 text-xs text-[#B91C1C]">{errors.password.message}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="doc-spec">{t('admin.specialization')}</Label>
              <Input
                id="doc-spec"
                className="mt-1"
                hasError={Boolean(errors.specialization)}
                {...register('specialization')}
              />
              {errors.specialization && (
                <p className="mt-1 text-xs text-[#B91C1C]">{errors.specialization.message}</p>
              )}
            </div>
            <div>
              <Label htmlFor="doc-slot">{t('admin.slotLength')}</Label>
              <Input
                id="doc-slot"
                type="number"
                min={5}
                max={60}
                className="mt-1"
                hasError={Boolean(errors.slotMinutes)}
                {...register('slotMinutes', { valueAsNumber: true })}
              />
              {errors.slotMinutes && (
                <p className="mt-1 text-xs text-[#B91C1C]">{errors.slotMinutes.message}</p>
              )}
            </div>
          </div>
          <div>
            <Label htmlFor="doc-room">Room Label (optional)</Label>
            <Input
              id="doc-room"
              placeholder="e.g. Room 101"
              className="mt-1"
              {...register('roomLabel')}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {t('app.cancel')}
            </Button>
            <Button type="submit" loading={createMutation.isPending}>
              {t('app.save')}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={t('admin.editDoctor')}
        description={editTarget?.name}
      >
        <div className="space-y-4">
          <div>
            <Label htmlFor="edit-spec">{t('admin.specialization')}</Label>
            <Input
              id="edit-spec"
              className="mt-1"
              value={editSpec}
              onChange={(e) => setEditSpec(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="edit-slot">{t('admin.slotLength')}</Label>
            <Input
              id="edit-slot"
              type="number"
              min={5}
              max={60}
              className="mt-1"
              value={editSlotMin}
              onChange={(e) => {
                const val = Number(e.target.value);
                setEditSlotMin(Number.isFinite(val) ? Math.min(60, Math.max(5, val)) : 15);
              }}
            />
          </div>
          <div>
            <Label htmlFor="edit-room">Room Label</Label>
            <Input
              id="edit-room"
              placeholder="e.g. Room 101"
              className="mt-1"
              value={editRoomLabel}
              onChange={(e) => setEditRoomLabel(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={editActive}
              onChange={(e) => setEditActive(e.target.checked)}
              className="h-5 w-5 accent-brand"
            />
            <span>{t('admin.activeOnPortal')}</span>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditTarget(null)}>
              {t('app.cancel')}
            </Button>
            <Button loading={updateMutation.isPending} onClick={() => updateMutation.mutate()}>
              {t('app.save')}
            </Button>
          </div>
        </div>
      </Dialog>
    </StaffLayout>
  );
}
