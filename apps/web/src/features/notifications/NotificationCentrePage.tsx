import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Download, Shield, Smartphone, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

interface NotificationItemDto {
  id: string;
  appointmentId: string;
  type: string;
  channel: string;
  locale: string;
  status: string;
  scheduledFor: string;
  sentAt: string | null;
  error: string | null;
  createdAt: string;
  appointment: {
    tokenNo: number;
    slotStart: string;
    clinic: { name: string; timezone: string };
    doctor: { user: { name: string } };
  };
}

interface SessionItemDto {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

interface ProfileMeDto {
  user: {
    id: string;
    name: string;
    phone: string;
    optedOut?: boolean;
    preferredLocale?: 'en' | 'te' | 'hi';
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
  };
}

export function NotificationCentrePage() {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const meQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => apiFetch<ProfileMeDto>('/auth/me'),
  });

  const notifsQuery = useQuery({
    queryKey: ['my-notifications'],
    queryFn: () => apiFetch<{ notifications: NotificationItemDto[] }>('/notifications/mine'),
  });

  const sessionsQuery = useQuery({
    queryKey: ['my-sessions'],
    queryFn: () => apiFetch<{ sessions: SessionItemDto[] }>('/auth/sessions'),
  });

  const [name, setName] = React.useState('');
  const [optedOut, setOptedOut] = React.useState(false);
  const [preferredLocale, setPreferredLocale] = React.useState<'en' | 'te' | 'hi'>('en');
  const [quietHoursStart, setQuietHoursStart] = React.useState('');
  const [quietHoursEnd, setQuietHoursEnd] = React.useState('');

  React.useEffect(() => {
    const u = meQuery.data?.user;
    if (!u) return;
    setName(u.name ?? '');
    setOptedOut(Boolean(u.optedOut));
    setPreferredLocale(u.preferredLocale ?? 'en');
    setQuietHoursStart(u.quietHoursStart ?? '');
    setQuietHoursEnd(u.quietHoursEnd ?? '');
  }, [meQuery.data]);

  const updatePrefsMutation = useMutation({
    mutationFn: () =>
      apiFetch('/auth/me', {
        method: 'PATCH',
        body: {
          name: name.trim() || undefined,
          optedOut,
          preferredLocale,
          quietHoursStart: quietHoursStart.trim() ? quietHoursStart.trim() : null,
          quietHoursEnd: quietHoursEnd.trim() ? quietHoursEnd.trim() : null,
        },
      }),
    onSuccess: () => {
      void i18n.changeLanguage(preferredLocale);
      showToast(t('notifications.preferencesSaved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['auth-me'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (sessionId: string) =>
      apiFetch(`/auth/sessions/${sessionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      showToast(t('notifications.sessionRevoked'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['my-sessions'] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const handleExportData = async () => {
    try {
      const payload = await apiFetch<Record<string, unknown>>('/auth/me/export');
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'clinicq-my-data.json';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast(t('notifications.exportSuccess'), 'success');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    }
  };

  return (
    <PatientLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-ink-primary">{t('notifications.title')}</h1>
          <Button type="button" variant="outline" size="sm" onClick={() => void handleExportData()}>
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{t('notifications.exportData')}</span>
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Bell className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>{t('notifications.preferencesTitle')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="profile-name" className="text-xs font-semibold text-ink-secondary">
                  {t('auth.nameLabel')}
                </label>
                <Input
                  id="profile-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="pref-locale" className="text-xs font-semibold text-ink-secondary">
                  {t('notifications.preferredLocale')}
                </label>
                <select
                  id="pref-locale"
                  value={preferredLocale}
                  onChange={(e) => setPreferredLocale(e.target.value as 'en' | 'te' | 'hi')}
                  className="h-12 w-full rounded-input border border-slate-300 bg-surface px-3 text-sm text-ink-primary focus:outline-none focus:ring-2 focus:ring-brand"
                >
                  <option value="en">English</option>
                  <option value="te">తెలుగు (Telugu)</option>
                  <option value="hi">हिन्दी (Hindi)</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="quiet-start" className="text-xs font-semibold text-ink-secondary">
                  {t('notifications.quietHoursStart')}
                </label>
                <Input
                  id="quiet-start"
                  type="time"
                  value={quietHoursStart}
                  onChange={(e) => setQuietHoursStart(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="quiet-end" className="text-xs font-semibold text-ink-secondary">
                  {t('notifications.quietHoursEnd')}
                </label>
                <Input
                  id="quiet-end"
                  type="time"
                  value={quietHoursEnd}
                  onChange={(e) => setQuietHoursEnd(e.target.value)}
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink-primary">
              <input
                type="checkbox"
                checked={optedOut}
                onChange={(e) => setOptedOut(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand focus:ring-brand"
              />
              <span>{t('notifications.optOutLabel')}</span>
            </label>

            <Button
              type="button"
              loading={updatePrefsMutation.isPending}
              onClick={() => updatePrefsMutation.mutate()}
            >
              {t('notifications.savePreferences')}
            </Button>
          </CardContent>
        </Card>

        <section className="space-y-3" aria-labelledby="notif-feed-heading">
          <h2
            id="notif-feed-heading"
            className="text-sm font-bold uppercase tracking-wide text-ink-secondary"
          >
            {t('notifications.historyTitle')}
          </h2>

          {notifsQuery.isLoading && <CardSkeleton />}
          {notifsQuery.isError && (
            <ErrorState
              message={t('notifications.loadError')}
              onRetry={() => void notifsQuery.refetch()}
            />
          )}

          {!notifsQuery.isLoading && !notifsQuery.isError && (
            <>
              {(notifsQuery.data?.notifications.length ?? 0) === 0 ? (
                <EmptyState
                  title={t('notifications.emptyHistory')}
                  icon={<Bell className="h-6 w-6" aria-hidden="true" />}
                />
              ) : (
                <div className="space-y-2.5">
                  {notifsQuery.data!.notifications.map((item) => (
                    <Card key={item.id}>
                      <CardContent className="flex flex-wrap items-center justify-between gap-2 p-4">
                        <div>
                          <p className="text-sm font-semibold text-ink-primary">
                            {item.type.replaceAll('_', ' ')} · #{item.appointment.tokenNo}
                          </p>
                          <p className="text-xs text-ink-secondary">
                            {item.appointment.doctor.user.name} · {item.appointment.clinic.name} ·{' '}
                            {item.channel.toUpperCase()}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold uppercase text-slate-700">
                            {item.status}
                          </span>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Shield className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>{t('notifications.sessionsTitle')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {sessionsQuery.isLoading && <CardSkeleton />}
            {!sessionsQuery.isLoading && (sessionsQuery.data?.sessions.length ?? 0) === 0 && (
              <p className="text-sm text-ink-secondary">{t('notifications.noSessions')}</p>
            )}
            {sessionsQuery.data?.sessions.map((session) => (
              <div
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3 text-sm"
              >
                <div className="flex items-center gap-2.5">
                  <Smartphone className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                  <div>
                    <p className="font-medium text-ink-primary">
                      {session.userAgent?.slice(0, 48) || t('notifications.browserSession')}
                    </p>
                    <p className="text-xs text-ink-secondary">
                      {session.ipAddress ?? '—'} ·{' '}
                      {new Date(session.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-[#B91C1C] hover:bg-red-50"
                  disabled={revokeSessionMutation.isPending}
                  onClick={() => revokeSessionMutation.mutate(session.id)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>{t('notifications.revokeSession')}</span>
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </PatientLayout>
  );
}
