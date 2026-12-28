import * as React from 'react';
import { putScheduleSchema, type ScheduleRangeInput } from '@clinicq/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

const WEEKDAY_KEYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export function ScheduleEditor() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const doctorsQuery = useQuery({
    queryKey: ['admin-doctors'],
    queryFn: () =>
      apiFetch<{ doctors: Array<{ id: string; name: string; slotMinutes: number }> }>('/doctors'),
  });

  const [doctorId, setDoctorId] = React.useState('');
  const [slotMinutes, setSlotMinutes] = React.useState(15);
  const [ranges, setRanges] = React.useState<ScheduleRangeInput[]>([]);
  const [validationError, setValidationError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const first = doctorsQuery.data?.doctors[0];
    if (!doctorId && first) {
      setDoctorId(first.id);
      setSlotMinutes(first.slotMinutes);
    }
  }, [doctorId, doctorsQuery.data]);

  const scheduleQuery = useQuery({
    queryKey: ['doctor-schedule', doctorId],
    queryFn: () =>
      apiFetch<{
        doctorId: string;
        ranges: ScheduleRangeInput[];
        draftRanges?: ScheduleRangeInput[] | null;
      }>(`/doctors/${doctorId}/schedule`),
    enabled: Boolean(doctorId),
  });

  React.useEffect(() => {
    if (scheduleQuery.data) {
      setRanges(scheduleQuery.data.ranges);
    }
    const doc = doctorsQuery.data?.doctors.find((d) => d.id === doctorId);
    if (doc) setSlotMinutes(doc.slotMinutes);
  }, [doctorId, doctorsQuery.data, scheduleQuery.data]);

  const saveDraftMutation = useMutation({
    mutationFn: async () => {
      const parsed = putScheduleSchema.safeParse({ ranges });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? t('admin.invalidScheduleRanges'));
      }
      return apiFetch(`/doctors/${doctorId}/schedule/draft`, {
        method: 'POST',
        body: { ranges: parsed.data.ranges },
      });
    },
    onSuccess: () => {
      setValidationError(null);
      showToast('Schedule draft saved without affecting live bookings', 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      const msg =
        err instanceof ApiError || err instanceof Error ? err.message : t('admin.saveFailed');
      setValidationError(msg);
      showToast(msg, 'error');
    },
  });

  const publishDraftMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/doctors/${doctorId}/schedule/publish`, {
        method: 'POST',
      }),
    onSuccess: () => {
      setValidationError(null);
      showToast('Draft schedule validated and published live', 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      const msg =
        err instanceof ApiError || err instanceof Error ? err.message : t('admin.saveFailed');
      setValidationError(msg);
      showToast(msg, 'error');
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsed = putScheduleSchema.safeParse({ ranges });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? t('admin.invalidScheduleRanges'));
      }
      await apiFetch(`/doctors/${doctorId}`, {
        method: 'PATCH',
        body: { slotMinutes },
      });
      return apiFetch(`/doctors/${doctorId}/schedule`, {
        method: 'PUT',
        body: { ranges: parsed.data.ranges },
      });
    },
    onSuccess: () => {
      setValidationError(null);
      showToast(t('admin.scheduleSavedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
      void queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
    },
    onError: (err) => {
      const msg =
        err instanceof ApiError || err instanceof Error ? err.message : t('admin.saveFailed');
      setValidationError(msg);
      showToast(msg, 'error');
    },
  });

  const addRangeForDay = (weekday: number) => {
    setRanges((prev) => [...prev, { weekday, startTime: '09:00', endTime: '13:00' }]);
  };

  const updateRange = (idx: number, field: 'startTime' | 'endTime', value: string) => {
    setRanges((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)));
  };

  const removeRange = (idx: number) => {
    setRanges((prev) => prev.filter((_, i) => i !== idx));
  };

  return (
    <StaffLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-ink-primary">{t('admin.scheduleTitle')}</h1>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              loading={saveDraftMutation.isPending}
              onClick={() => saveDraftMutation.mutate()}
            >
              <span>Save Draft</span>
            </Button>
            {scheduleQuery.data?.draftRanges && scheduleQuery.data.draftRanges.length > 0 && (
              <Button
                variant="secondary"
                loading={publishDraftMutation.isPending}
                onClick={() => publishDraftMutation.mutate()}
              >
                <span>Publish Draft ({scheduleQuery.data.draftRanges.length})</span>
              </Button>
            )}
            <Button loading={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{t('admin.saveSchedule')}</span>
            </Button>
          </div>
        </div>

        <Card>
          <CardContent className="grid gap-4 p-5 sm:grid-cols-2">
            <div>
              <Label htmlFor="sched-doctor">{t('booking.confirmDoctor')}</Label>
              <select
                id="sched-doctor"
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="mt-1.5 min-h-12 w-full rounded-input border border-border-strong bg-surface px-3 text-base"
              >
                {doctorsQuery.data?.doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="sched-slot-len">{t('admin.slotLength')}</Label>
              <Input
                id="sched-slot-len"
                type="number"
                min={5}
                max={60}
                className="mt-1.5"
                value={slotMinutes}
                onChange={(e) => setSlotMinutes(Number(e.target.value) || 15)}
              />
            </div>
          </CardContent>
        </Card>

        {validationError && (
          <p
            role="alert"
            className="rounded-input border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-[#B91C1C]"
          >
            {validationError}
          </p>
        )}

        {scheduleQuery.isLoading && <CardSkeleton />}
        {scheduleQuery.isError && (
          <ErrorState
            message={t('admin.loadScheduleError')}
            onRetry={() => void scheduleQuery.refetch()}
          />
        )}

        {scheduleQuery.data && (
          <div className="space-y-3">
            {WEEKDAY_KEYS.map((weekdayKey, weekday) => {
              const dayName = t(`weekdays.${weekdayKey}`);
              const dayItems = ranges
                .map((r, idx) => ({ ...r, idx }))
                .filter((r) => r.weekday === weekday);

              return (
                <Card key={weekdayKey}>
                  <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-[120px] pt-2">
                      <span className="font-bold text-ink-primary">{dayName}</span>
                    </div>

                    <div className="flex flex-1 flex-col gap-2">
                      {dayItems.length === 0 ? (
                        <p className="py-2 text-sm text-ink-tertiary">{t('admin.closedDayOff')}</p>
                      ) : (
                        dayItems.map((item) => (
                          <div key={item.idx} className="flex flex-wrap items-center gap-2">
                            <Input
                              type="time"
                              aria-label={t('admin.dayStartTimeAria', { day: dayName })}
                              value={item.startTime}
                              onChange={(e) => updateRange(item.idx, 'startTime', e.target.value)}
                              className="w-36"
                            />
                            <span className="text-sm text-ink-secondary">
                              {t('admin.timeRangeTo')}
                            </span>
                            <Input
                              type="time"
                              aria-label={t('admin.dayEndTimeAria', { day: dayName })}
                              value={item.endTime}
                              onChange={(e) => updateRange(item.idx, 'endTime', e.target.value)}
                              className="w-36"
                            />
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('admin.removeRangeAria')}
                              onClick={() => removeRange(item.idx)}
                            >
                              <Trash2 className="h-4 w-4 text-[#B91C1C]" aria-hidden="true" />
                            </Button>
                          </div>
                        ))
                      )}
                    </div>

                    <Button variant="outline" size="sm" onClick={() => addRangeForDay(weekday)}>
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>{t('admin.addRange')}</span>
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </StaffLayout>
  );
}
