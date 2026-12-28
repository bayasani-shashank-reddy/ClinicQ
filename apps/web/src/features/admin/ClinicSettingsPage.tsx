import * as React from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  createStaffMemberSchema,
  STAFF_PERMISSIONS,
  type CreateStaffMemberInput,
  type FairnessPolicy,
  type StaffPermission,
} from '@clinicq/shared';
import type { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus, ShieldCheck, Users } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

interface ClinicProfileDto {
  id: string;
  name: string;
  address: string;
  phone: string;
  timezone: string;
  slug: string;
  description: string | null;
  settings?: {
    autoNoShowMinutes?: number | null;
    defaultGraceMinutes?: number;
    defaultFairnessPolicy?: FairnessPolicy;
  };
}

interface StaffMemberDto {
  id: string;
  name: string;
  email: string | null;
  phone: string;
  role: 'receptionist' | 'admin';
  permissions?: Partial<Record<StaffPermission, boolean>>;
  isActive: boolean;
}

export function ClinicSettingsPage() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const clinicQuery = useQuery({
    queryKey: ['clinic-profile-me'],
    queryFn: () => apiFetch<{ clinic: ClinicProfileDto }>('/clinics/me'),
  });

  const staffQuery = useQuery({
    queryKey: ['clinic-staff'],
    queryFn: () => apiFetch<{ staff: StaffMemberDto[] }>('/staff'),
  });

  const [name, setName] = React.useState('');
  const [address, setAddress] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [autoNoShowMinutes, setAutoNoShowMinutes] = React.useState<string>('30');
  const [defaultGraceMinutes, setDefaultGraceMinutes] = React.useState(15);
  const [defaultFairnessPolicy, setDefaultFairnessPolicy] =
    React.useState<FairnessPolicy>('scheduled_first');

  React.useEffect(() => {
    const c = clinicQuery.data?.clinic;
    if (!c) return;
    setName(c.name);
    setAddress(c.address);
    setPhone(c.phone);
    setDescription(c.description ?? '');
    setAutoNoShowMinutes(
      c.settings?.autoNoShowMinutes != null ? String(c.settings.autoNoShowMinutes) : '',
    );
    setDefaultGraceMinutes(c.settings?.defaultGraceMinutes ?? 15);
    setDefaultFairnessPolicy(c.settings?.defaultFairnessPolicy ?? 'scheduled_first');
  }, [clinicQuery.data]);

  const updateClinicMutation = useMutation({
    mutationFn: () =>
      apiFetch('/clinics/me', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          address: address.trim(),
          phone: phone.trim(),
          description: description.trim() || null,
          settings: {
            autoNoShowMinutes: autoNoShowMinutes.trim() ? Number(autoNoShowMinutes) : null,
            defaultGraceMinutes: Number(defaultGraceMinutes),
            defaultFairnessPolicy,
          },
        },
      }),
    onSuccess: () => {
      showToast(t('admin.clinicSavedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['clinic-profile-me'] });
      void queryClient.invalidateQueries({ queryKey: ['clinics'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.input<typeof createStaffMemberSchema>, unknown, CreateStaffMemberInput>({
    resolver: zodResolver(createStaffMemberSchema),
    defaultValues: { role: 'receptionist' },
  });

  const [newStaffPerms, setNewStaffPerms] = React.useState<
    Partial<Record<StaffPermission, boolean>>
  >({ canOverrideQueue: true });

  const createStaffMutation = useMutation({
    mutationFn: (data: CreateStaffMemberInput) =>
      apiFetch('/staff', {
        method: 'POST',
        body: { ...data, permissions: newStaffPerms },
      }),
    onSuccess: () => {
      showToast(t('admin.staffCreatedToast'), 'success');
      reset({ role: 'receptionist', name: '', email: '', phone: '', password: '' });
      setNewStaffPerms({ canOverrideQueue: true });
      void queryClient.invalidateQueries({ queryKey: ['clinic-staff'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const updateStaffPermMutation = useMutation({
    mutationFn: ({
      id,
      permissions,
    }: {
      id: string;
      permissions: Partial<Record<StaffPermission, boolean>>;
    }) =>
      apiFetch(`/staff/${id}`, {
        method: 'PATCH',
        body: { permissions },
      }),
    onSuccess: () => {
      showToast(t('admin.staffUpdatedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['clinic-staff'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const toggleStaffMutation = useMutation({
    mutationFn: (member: StaffMemberDto) =>
      apiFetch(`/staff/${member.id}`, {
        method: 'PATCH',
        body: { isActive: !member.isActive },
      }),
    onSuccess: () => {
      showToast(t('admin.staffUpdatedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['clinic-staff'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  return (
    <StaffLayout>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-ink-primary">{t('admin.clinicSettingsTitle')}</h1>

        {clinicQuery.isLoading && <CardSkeleton />}
        {clinicQuery.isError && (
          <ErrorState message={t('app.retry')} onRetry={() => void clinicQuery.refetch()} />
        )}

        {clinicQuery.data?.clinic && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>{t('admin.clinicProfileCard')}</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  updateClinicMutation.mutate();
                }}
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="clinic-name">{t('admin.clinicNameLabel')}</Label>
                    <Input
                      id="clinic-name"
                      className="mt-1"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="clinic-phone">{t('auth.phoneLabel')}</Label>
                    <Input
                      id="clinic-phone"
                      className="mt-1"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div>
                  <Label htmlFor="clinic-address">{t('admin.clinicAddressLabel')}</Label>
                  <Input
                    id="clinic-address"
                    className="mt-1"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <Label htmlFor="clinic-desc">{t('admin.clinicDescLabel')}</Label>
                  <Input
                    id="clinic-desc"
                    className="mt-1"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <Label htmlFor="clinic-grace">{t('admin.graceMinutesLabel')}</Label>
                    <Input
                      id="clinic-grace"
                      type="number"
                      min={0}
                      max={60}
                      className="mt-1"
                      value={defaultGraceMinutes}
                      onChange={(e) => setDefaultGraceMinutes(Number(e.target.value) || 0)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="clinic-autonoshow">{t('admin.autoNoShowLabel')}</Label>
                    <Input
                      id="clinic-autonoshow"
                      type="number"
                      min={10}
                      max={180}
                      placeholder="30"
                      className="mt-1"
                      value={autoNoShowMinutes}
                      onChange={(e) => setAutoNoShowMinutes(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="clinic-policy">{t('admin.fairnessLabel')}</Label>
                    <select
                      id="clinic-policy"
                      value={defaultFairnessPolicy}
                      onChange={(e) => setDefaultFairnessPolicy(e.target.value as FairnessPolicy)}
                      className="mt-1 h-12 w-full rounded-input border border-border-strong bg-surface px-3 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-brand"
                    >
                      <option value="scheduled_first">scheduled_first</option>
                      <option value="check_in_order">check_in_order</option>
                      <option value="walk_in_interleave">walk_in_interleave</option>
                    </select>
                  </div>
                </div>

                <Button type="submit" loading={updateClinicMutation.isPending}>
                  {t('app.save')}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>{t('admin.staffTitle')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <form
              onSubmit={handleSubmit((d) => createStaffMutation.mutate(d))}
              noValidate
              className="grid gap-3 rounded-card border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2 lg:grid-cols-5"
            >
              <div>
                <Input placeholder={t('admin.staffNamePlaceholder')} {...register('name')} />
                {errors.name && (
                  <p className="mt-1 text-xs text-[#B91C1C]">{errors.name.message}</p>
                )}
              </div>
              <div>
                <Input
                  type="email"
                  placeholder={t('admin.loginEmailLabel')}
                  {...register('email')}
                />
                {errors.email && (
                  <p className="mt-1 text-xs text-[#B91C1C]">{errors.email.message}</p>
                )}
              </div>
              <div>
                <Input type="tel" placeholder="+919876543210" {...register('phone')} />
                {errors.phone && (
                  <p className="mt-1 text-xs text-[#B91C1C]">{errors.phone.message}</p>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  type="password"
                  placeholder={t('admin.initialPasswordLabel')}
                  {...register('password')}
                />
                <select
                  aria-label="Role"
                  className="h-12 rounded-input border border-border-strong bg-surface px-2 text-sm"
                  {...register('role')}
                >
                  <option value="receptionist">receptionist</option>
                  <option value="admin">admin</option>
                </select>
              </div>
              <Button type="submit" loading={createStaffMutation.isPending}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('admin.addStaff')}</span>
              </Button>
              <div className="col-span-full flex flex-wrap gap-3 border-t border-slate-200 pt-2 text-xs text-ink-secondary">
                {STAFF_PERMISSIONS.map((perm) => (
                  <label key={perm} className="inline-flex items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={Boolean(newStaffPerms[perm])}
                      onChange={(e) =>
                        setNewStaffPerms((prev) => ({ ...prev, [perm]: e.target.checked }))
                      }
                      className="h-4 w-4 accent-brand"
                    />
                    <span>{perm}</span>
                  </label>
                ))}
              </div>
            </form>

            {staffQuery.isError && (
              <ErrorState message={t('app.retry')} onRetry={() => void staffQuery.refetch()} />
            )}

            <div className="space-y-2">
              {staffQuery.data?.staff.map((member) => (
                <div
                  key={member.id}
                  className="space-y-2 rounded-input border border-slate-200 p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="flex items-center gap-1.5 font-semibold text-ink-primary">
                        <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
                        <span>{member.name}</span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs uppercase text-ink-secondary">
                          {member.role}
                        </span>
                      </p>
                      <p className="text-xs text-ink-secondary">
                        {member.email} · {member.phone}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={toggleStaffMutation.isPending}
                      onClick={() => toggleStaffMutation.mutate(member)}
                    >
                      {member.isActive
                        ? t('systemHealth.activeService')
                        : t('systemHealth.inactiveService')}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-3 border-t border-slate-100 pt-2 text-xs text-ink-secondary">
                    {STAFF_PERMISSIONS.map((perm) => (
                      <label key={perm} className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={Boolean(member.permissions?.[perm])}
                          disabled={updateStaffPermMutation.isPending}
                          onChange={(e) =>
                            updateStaffPermMutation.mutate({
                              id: member.id,
                              permissions: { [perm]: e.target.checked },
                            })
                          }
                          className="h-3.5 w-3.5 accent-brand"
                        />
                        <span>{perm}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </StaffLayout>
  );
}
