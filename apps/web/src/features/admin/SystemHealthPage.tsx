import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Database, Plus, RefreshCw, ShieldCheck, Stethoscope } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

interface SystemHealthDto {
  timestamp: string;
  postgres: { status: string; latencyMs: number };
  redis: { status: string };
  outbox: { pendingCount: number; dlqCount: number };
  sessions: { activeStaffSessions: number };
  circuitBreakers: {
    whatsapp: string;
    sms: string;
  };
  auditChain: { valid: boolean; checkedCount: number; brokenAuditId?: string };
}

interface DlqItemDto {
  id: string;
  type: string;
  channel: string;
  status: string;
  lastError: string | null;
  attempts: number;
  createdAt: string;
}

interface ClinicServiceDto {
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  bufferMinutes: number;
  isActive: boolean;
}

export function SystemHealthPage() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const healthQuery = useQuery({
    queryKey: ['system-health'],
    queryFn: () => apiFetch<SystemHealthDto>('/admin/system-health'),
    refetchInterval: 30_000,
  });

  const dlqQuery = useQuery({
    queryKey: ['notifications-dlq'],
    queryFn: () => apiFetch<{ dlq: DlqItemDto[] }>('/notifications/dlq'),
  });

  const servicesQuery = useQuery({
    queryKey: ['clinic-services-admin'],
    queryFn: () => apiFetch<{ services: ClinicServiceDto[] }>('/services'),
  });

  const [serviceName, setServiceName] = React.useState('');
  const [durationMinutes, setDurationMinutes] = React.useState(15);

  const retryDlqMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/notifications/dlq/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      showToast(t('systemHealth.dlqRetried'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['notifications-dlq'] });
      void queryClient.invalidateQueries({ queryKey: ['system-health'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const createServiceMutation = useMutation({
    mutationFn: () =>
      apiFetch('/services', {
        method: 'POST',
        body: {
          name: serviceName.trim(),
          durationMinutes: Number(durationMinutes),
          bufferMinutes: 0,
        },
      }),
    onSuccess: () => {
      setServiceName('');
      showToast(t('systemHealth.serviceCreated'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['clinic-services-admin'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const toggleServiceMutation = useMutation({
    mutationFn: (svc: ClinicServiceDto) =>
      apiFetch(`/services/${svc.id}`, {
        method: 'PATCH',
        body: { isActive: !svc.isActive },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['clinic-services-admin'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const health = healthQuery.data;

  return (
    <StaffLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-ink-primary">{t('systemHealth.title')}</h1>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void healthQuery.refetch()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{t('app.retry')}</span>
          </Button>
        </div>

        {healthQuery.isLoading && <CardSkeleton />}
        {healthQuery.isError && (
          <ErrorState
            message={t('systemHealth.loadError')}
            onRetry={() => void healthQuery.refetch()}
          />
        )}

        {health && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase text-ink-secondary">
                  <Database className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>PostgreSQL</span>
                </div>
                <p className="mt-1 text-2xl font-bold text-ink-primary">{health.postgres.status}</p>
                <p className="text-xs text-ink-secondary">{health.postgres.latencyMs} ms</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase text-ink-secondary">
                  <Activity className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>Redis</span>
                </div>
                <p className="mt-1 text-2xl font-bold text-ink-primary">{health.redis.status}</p>
                <p className="text-xs text-ink-secondary">
                  WA: {health.circuitBreakers.whatsapp} · SMS: {health.circuitBreakers.sms}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">
                  {t('systemHealth.outboxQueue')}
                </p>
                <p className="mt-1 text-2xl font-bold text-ink-primary">
                  {health.outbox.pendingCount} / {health.outbox.dlqCount} DLQ
                </p>
                <p className="text-xs text-ink-secondary">
                  {t('systemHealth.staffSessions', { count: health.sessions.activeStaffSessions })}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase text-ink-secondary">
                  <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>{t('systemHealth.auditChain')}</span>
                </div>
                <p className="mt-1 text-2xl font-bold text-ink-primary">
                  {health.auditChain.valid
                    ? t('systemHealth.validChain')
                    : t('systemHealth.brokenChain')}
                </p>
                <p className="text-xs text-ink-secondary">
                  {t('systemHealth.checkedEntries', { count: health.auditChain.checkedCount })}
                </p>
              </CardContent>
            </Card>
          </div>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('systemHealth.dlqTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {dlqQuery.isError ? (
              <ErrorState
                message={t('systemHealth.loadError')}
                onRetry={() => void dlqQuery.refetch()}
              />
            ) : (dlqQuery.data?.dlq.length ?? 0) === 0 ? (
              <p className="text-sm text-ink-secondary">{t('systemHealth.noDlq')}</p>
            ) : (
              dlqQuery.data!.dlq.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3 text-sm"
                >
                  <div>
                    <p className="font-semibold text-ink-primary">
                      {item.type} ({item.channel.toUpperCase()})
                    </p>
                    <p className="text-xs text-[#B91C1C]">{item.lastError ?? 'Delivery failed'}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-semibold uppercase text-[#B91C1C]">
                      {item.status}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      loading={retryDlqMutation.isPending}
                      onClick={() => retryDlqMutation.mutate(item.id)}
                    >
                      {t('systemHealth.retryJob')}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Stethoscope className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>{t('systemHealth.servicesTitle')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              className="grid gap-3 sm:grid-cols-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (serviceName.trim()) createServiceMutation.mutate();
              }}
            >
              <Input
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                placeholder={t('systemHealth.serviceNamePlaceholder')}
                required
                className="sm:col-span-2"
              />
              <Input
                type="number"
                min={5}
                max={60}
                value={durationMinutes}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setDurationMinutes(Number.isFinite(val) ? Math.min(60, Math.max(5, val)) : 15);
                }}
                aria-label={t('systemHealth.durationLabel')}
              />
              <Button type="submit" loading={createServiceMutation.isPending}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t('systemHealth.addService')}</span>
              </Button>
            </form>

            <div className="space-y-2">
              {servicesQuery.data?.services.map((svc) => (
                <div
                  key={svc.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3 text-sm"
                >
                  <div>
                    <p className="font-semibold text-ink-primary">{svc.name}</p>
                    <p className="text-xs text-ink-secondary">
                      {svc.durationMinutes}m + {svc.bufferMinutes}m buffer
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => toggleServiceMutation.mutate(svc)}
                  >
                    {svc.isActive
                      ? t('systemHealth.activeService')
                      : t('systemHealth.inactiveService')}
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </StaffLayout>
  );
}
