import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Clock, Download, MessageSquare, Star, TrendingUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { API_BASE_URL, ApiError, apiFetch, getAccessToken, setAccessToken } from '@/lib/api';

interface ClinicAnalyticsDto {
  clinicId: string;
  clinicName: string;
  windowDays: number;
  summary: {
    totalBookings: number;
    completedCount: number;
    checkedInCount: number;
    noShowCount: number;
    cancelledCount: number;
    walkInCount: number;
    noShowRatePercent: number;
    avgActualWaitMinutes: number;
    avgFeedbackRating: number | null;
    feedbackCount: number;
  };
  funnel: {
    booked: number;
    checkedIn: number;
    completed: number;
    cancelled: number;
    noShow: number;
  };
  waitAccuracy: {
    sampleCount: number;
    maeMinutes: number;
    intervalCoveragePercent: number;
  };
  peakHours: Array<{ hour: number; count: number }>;
  doctorUtilization: Array<{
    doctorId: string;
    doctorName: string;
    specialization: string;
    totalAppointments: number;
    completedCount: number;
    noShowCount: number;
    avgConsultMinutes: number;
    totalConsultMinutes: number;
  }>;
}

interface FeedbackItemDto {
  id: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  doctor: { user: { name: string } };
}

export function AnalyticsPage() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [days, setDays] = React.useState(30);

  const analyticsQuery = useQuery({
    queryKey: ['clinic-analytics', days],
    queryFn: () => apiFetch<ClinicAnalyticsDto>(`/analytics/clinic?days=${days}`),
  });

  const feedbackQuery = useQuery({
    queryKey: ['clinic-feedback'],
    queryFn: () => apiFetch<{ feedback: FeedbackItemDto[] }>('/feedback/clinic'),
  });

  const handleExportCsv = async () => {
    try {
      const doFetch = (bearer: string | null) =>
        fetch(`${API_BASE_URL}/analytics/clinic/export?days=${days}&format=csv`, {
          headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
          credentials: 'include',
        });

      let res = await doFetch(getAccessToken());
      if (res.status === 401) {
        const refreshed = await apiFetch<{ accessToken: string }>('/auth/refresh', {
          method: 'POST',
          skipAuthRefresh: true,
        });
        setAccessToken(refreshed.accessToken);
        res = await doFetch(refreshed.accessToken);
      }
      if (!res.ok) throw new ApiError(res.status, 'EXPORT_FAILED', 'Export failed');
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clinicq-analytics-${days}d.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(t('analytics.exportReady'), 'success');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    }
  };

  const report = analyticsQuery.data;
  const maxPeak = Math.max(1, ...(report?.peakHours.map((p) => p.count) ?? [1]));

  return (
    <StaffLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-ink-primary">{t('analytics.title')}</h1>
            <p className="text-sm text-ink-secondary">{report?.clinicName ?? ''}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[7, 14, 30].map((d) => (
              <Button
                key={d}
                type="button"
                size="sm"
                variant={days === d ? 'primary' : 'outline'}
                onClick={() => setDays(d)}
              >
                {t('analytics.daysWindow', { days: d })}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleExportCsv()}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{t('analytics.exportCsv')}</span>
            </Button>
          </div>
        </div>

        {analyticsQuery.isLoading && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {analyticsQuery.isError && (
          <ErrorState
            message={t('analytics.loadError')}
            onRetry={() => void analyticsQuery.refetch()}
          />
        )}

        {report && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs font-semibold uppercase text-ink-secondary">
                    {t('analytics.totalBookings')}
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-ink-primary">
                    {report.summary.totalBookings}
                  </p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    {t('analytics.completedLabel', { count: report.summary.completedCount })}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-4">
                  <p className="text-xs font-semibold uppercase text-ink-secondary">
                    {t('analytics.noShowRate')}
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-ink-primary">
                    {report.summary.noShowRatePercent}%
                  </p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    {t('analytics.noShowCount', { count: report.summary.noShowCount })}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-4">
                  <p className="text-xs font-semibold uppercase text-ink-secondary">
                    {t('analytics.avgActualWait')}
                  </p>
                  <p className="mt-1 text-3xl font-extrabold tabular-nums text-brand">
                    {report.summary.avgActualWaitMinutes}m
                  </p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    MAE: {report.waitAccuracy.maeMinutes}m ·{' '}
                    {report.waitAccuracy.intervalCoveragePercent}%
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="p-4">
                  <p className="text-xs font-semibold uppercase text-ink-secondary">
                    {t('analytics.patientRating')}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-3xl font-extrabold tabular-nums text-ink-primary">
                    <span>{report.summary.avgFeedbackRating ?? '—'}</span>
                    <Star className="h-5 w-5 text-amber-500" aria-hidden="true" />
                  </p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    {t('analytics.feedbackCount', { count: report.summary.feedbackCount })}
                  </p>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <BarChart3 className="h-4 w-4 text-brand" aria-hidden="true" />
                    <span>{t('analytics.peakHours')}</span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {report.peakHours.map((slot) => (
                    <div key={slot.hour} className="flex items-center gap-3 text-xs">
                      <span className="w-12 font-mono text-ink-secondary">
                        {String(slot.hour).padStart(2, '0')}:00
                      </span>
                      <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-brand transition-all"
                          style={{ width: `${Math.round((slot.count / maxPeak) * 100)}%` }}
                        />
                      </div>
                      <span className="w-8 text-right font-semibold tabular-nums text-ink-primary">
                        {slot.count}
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <TrendingUp className="h-4 w-4 text-brand" aria-hidden="true" />
                    <span>{t('analytics.doctorUtilization')}</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-200 text-xs uppercase text-ink-secondary">
                        <tr>
                          <th className="py-2 pr-3">{t('booking.confirmDoctor')}</th>
                          <th className="px-2 py-2 text-right">{t('analytics.bookedCol')}</th>
                          <th className="px-2 py-2 text-right">{t('analytics.doneCol')}</th>
                          <th className="px-2 py-2 text-right">{t('analytics.consultMinsCol')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {report.doctorUtilization.map((doc) => (
                          <tr key={doc.doctorId}>
                            <td className="py-2.5 pr-3">
                              <p className="font-semibold text-ink-primary">{doc.doctorName}</p>
                              <p className="text-xs text-ink-secondary">{doc.specialization}</p>
                            </td>
                            <td className="px-2 py-2.5 text-right tabular-nums">
                              {doc.totalAppointments}
                            </td>
                            <td className="px-2 py-2.5 text-right tabular-nums">
                              {doc.completedCount}
                            </td>
                            <td className="px-2 py-2.5 text-right tabular-nums">
                              {doc.totalConsultMinutes}m
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <MessageSquare className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>{t('analytics.recentFeedback')}</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {feedbackQuery.isError ? (
                  <ErrorState
                    message={t('analytics.loadError')}
                    onRetry={() => void feedbackQuery.refetch()}
                  />
                ) : (feedbackQuery.data?.feedback.length ?? 0) === 0 ? (
                  <p className="text-sm text-ink-secondary">{t('analytics.noFeedback')}</p>
                ) : (
                  feedbackQuery.data!.feedback.slice(0, 8).map((fb) => (
                    <div
                      key={fb.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-ink-primary">{fb.doctor.user.name}</p>
                        {fb.comment && <p className="text-xs text-ink-secondary">{fb.comment}</p>}
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                        <Star className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{fb.rating}/5</span>
                      </span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </>
        )}

        {report && (
          <p className="flex items-center gap-1.5 text-xs text-ink-secondary">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {t('analytics.accuracySummary', {
                samples: report.waitAccuracy.sampleCount,
                mae: report.waitAccuracy.maeMinutes,
                coverage: report.waitAccuracy.intervalCoveragePercent,
              })}
            </span>
          </p>
        )}
      </div>
    </StaffLayout>
  );
}
