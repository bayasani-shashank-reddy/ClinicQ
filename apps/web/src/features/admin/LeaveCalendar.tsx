import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, CalendarOff, Check, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import { ApiError, apiFetch } from '@/lib/api';
import { getTodayDateStringInTimezone } from '@/lib/date';

interface ExceptionDto {
  id: string;
  date: string;
  kind: 'off' | 'custom_hours';
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  approvalStatus?: 'approved' | 'pending' | 'rejected';
}

export function LeaveCalendar() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const doctorsQuery = useQuery({
    queryKey: ['admin-doctors'],
    queryFn: () => apiFetch<{ doctors: Array<{ id: string; name: string }> }>('/doctors'),
  });

  const [doctorId, setDoctorId] = React.useState('');
  const [date, setDate] = React.useState(() => getTodayDateStringInTimezone('Asia/Kolkata'));
  const [kind, setKind] = React.useState<'off' | 'custom_hours'>('off');
  const [startTime, setStartTime] = React.useState('10:00');
  const [endTime, setEndTime] = React.useState('14:00');
  const [note, setNote] = React.useState('');

  // Substitute reassignment state (FR-28)
  const [targetDoctorId, setTargetDoctorId] = React.useState('');
  const [reassignDate, setReassignDate] = React.useState(() =>
    getTodayDateStringInTimezone('Asia/Kolkata'),
  );

  // Bulk closure state (FR-58)
  const [bulkDatesRaw, setBulkDatesRaw] = React.useState('');
  const [bulkNote, setBulkNote] = React.useState('Clinic Public Holiday');

  React.useEffect(() => {
    if (doctorId) return;
    if (user?.role === 'doctor' && user.doctorProfile?.id) {
      setDoctorId(user.doctorProfile.id);
    } else if (doctorsQuery.data?.doctors[0]) {
      setDoctorId(doctorsQuery.data.doctors[0].id);
    }
  }, [doctorId, doctorsQuery.data, user]);

  React.useEffect(() => {
    const sub = doctorsQuery.data?.doctors.find((d) => d.id !== doctorId);
    if (sub) setTargetDoctorId(sub.id);
  }, [doctorId, doctorsQuery.data]);

  const scheduleQuery = useQuery({
    queryKey: ['doctor-schedule', doctorId],
    queryFn: () => apiFetch<{ exceptions: ExceptionDto[] }>(`/doctors/${doctorId}/schedule`),
    enabled: Boolean(doctorId),
  });

  const addMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/doctors/${doctorId}/exceptions`, {
        method: 'POST',
        body: {
          date,
          kind,
          ...(kind === 'custom_hours' ? { startTime, endTime } : {}),
          note: note.trim() || undefined,
        },
      }),
    onSuccess: () => {
      showToast(
        isAdmin
          ? t('admin.exceptionSavedToast')
          : 'Leave request submitted for clinic admin approval',
        'success',
      );
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('admin.exceptionSaveError'), 'error');
    },
  });

  const approveMutation = useMutation({
    mutationFn: ({
      exceptionId,
      approvalStatus,
    }: {
      exceptionId: string;
      approvalStatus: 'approved' | 'rejected';
    }) =>
      apiFetch(`/doctors/${doctorId}/exceptions/${exceptionId}/approval`, {
        method: 'PATCH',
        body: { approvalStatus },
      }),
    onSuccess: () => {
      showToast('Leave approval status updated', 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('admin.exceptionSaveError'), 'error');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (exceptionId: string) =>
      apiFetch(`/doctors/${doctorId}/exceptions/${exceptionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      showToast(t('admin.exceptionRemovedToast'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('admin.exceptionSaveError'), 'error');
    },
  });

  const reassignMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ reassignedCount: number }>(`/doctors/${doctorId}/reassign`, {
        method: 'POST',
        body: { targetDoctorId, visitDate: reassignDate },
      }),
    onSuccess: (res) => {
      showToast(`Reassigned ${res.reassignedCount} patient appointment(s)`, 'success');
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : 'Reassignment failed', 'error');
    },
  });

  const bulkClosureMutation = useMutation({
    mutationFn: () => {
      const dates = bulkDatesRaw
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
      return apiFetch<{ totalExceptionsSaved: number }>('/doctors/bulk-exceptions', {
        method: 'POST',
        body: { dates, note: bulkNote.trim() || undefined },
      });
    },
    onSuccess: (res) => {
      showToast(`Applied clinic closure (${res.totalExceptionsSaved} doctor-days)`, 'success');
      setBulkDatesRaw('');
      void queryClient.invalidateQueries({ queryKey: ['doctor-schedule', doctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : 'Bulk closure failed', 'error');
    },
  });

  return (
    <StaffLayout>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-ink-primary">{t('admin.leaveTitle')}</h1>

        <Card>
          <CardContent className="space-y-4 p-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <Label htmlFor="leave-doc">{t('booking.confirmDoctor')}</Label>
                <select
                  id="leave-doc"
                  value={doctorId}
                  disabled={user?.role === 'doctor'}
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
                <Label htmlFor="leave-date">{t('admin.dateLabel')}</Label>
                <Input
                  id="leave-date"
                  type="date"
                  className="mt-1.5"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="leave-kind">{t('admin.exceptionTypeLabel')}</Label>
                <select
                  id="leave-kind"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as 'off' | 'custom_hours')}
                  className="mt-1.5 min-h-12 w-full rounded-input border border-border-strong bg-surface px-3 text-base"
                >
                  <option value="off">{t('admin.leaveOff')}</option>
                  <option value="custom_hours">{t('admin.customHours')}</option>
                </select>
              </div>
            </div>

            {kind === 'custom_hours' && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="exc-start">{t('admin.customStartTime')}</Label>
                  <Input
                    id="exc-start"
                    type="time"
                    className="mt-1.5"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="exc-end">{t('admin.customEndTime')}</Label>
                  <Input
                    id="exc-end"
                    type="time"
                    className="mt-1.5"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Label htmlFor="leave-note">{t('admin.noteOptional')}</Label>
                <Input
                  id="leave-note"
                  className="mt-1.5"
                  placeholder={t('admin.notePlaceholder')}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <Button loading={addMutation.isPending} onClick={() => addMutation.mutate()}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{isAdmin ? t('admin.addException') : 'Request Leave'}</span>
              </Button>
            </div>
          </CardContent>
        </Card>

        {isAdmin && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ArrowRightLeft className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>Substitute Doctor Reassignment</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="sub-doc">Substitute Doctor</Label>
                    <select
                      id="sub-doc"
                      value={targetDoctorId}
                      onChange={(e) => setTargetDoctorId(e.target.value)}
                      className="mt-1 h-11 w-full rounded-input border border-border-strong bg-surface px-3 text-sm"
                    >
                      {doctorsQuery.data?.doctors
                        .filter((d) => d.id !== doctorId)
                        .map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="reassign-date">Visit Date</Label>
                    <Input
                      id="reassign-date"
                      type="date"
                      className="mt-1"
                      value={reassignDate}
                      onChange={(e) => setReassignDate(e.target.value)}
                    />
                  </div>
                </div>
                <Button
                  variant="secondary"
                  disabled={!targetDoctorId || !doctorId}
                  loading={reassignMutation.isPending}
                  onClick={() => reassignMutation.mutate()}
                >
                  Reassign Active Bookings
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CalendarOff className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>Bulk Clinic Holiday Closure</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="bulk-dates">Dates (YYYY-MM-DD comma separated)</Label>
                    <Input
                      id="bulk-dates"
                      className="mt-1"
                      placeholder="2026-12-25, 2026-12-26"
                      value={bulkDatesRaw}
                      onChange={(e) => setBulkDatesRaw(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="bulk-note">Holiday Note</Label>
                    <Input
                      id="bulk-note"
                      className="mt-1"
                      value={bulkNote}
                      onChange={(e) => setBulkNote(e.target.value)}
                    />
                  </div>
                </div>
                <Button
                  variant="outline"
                  disabled={!bulkDatesRaw.trim()}
                  loading={bulkClosureMutation.isPending}
                  onClick={() => bulkClosureMutation.mutate()}
                >
                  Apply Clinic-Wide Closure
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

        {scheduleQuery.isLoading && <CardSkeleton />}
        {scheduleQuery.isError && (
          <ErrorState
            message={
              scheduleQuery.error instanceof Error
                ? scheduleQuery.error.message
                : t('admin.loadExceptionsError')
            }
            onRetry={() => void scheduleQuery.refetch()}
          />
        )}

        {!scheduleQuery.isLoading &&
          !scheduleQuery.isError &&
          (scheduleQuery.data?.exceptions.length === 0 ? (
            <EmptyState
              title={t('admin.noExceptions')}
              icon={<CalendarOff className="h-6 w-6" aria-hidden="true" />}
            />
          ) : (
            <div className="space-y-2.5">
              {scheduleQuery.data?.exceptions.map((exc) => (
                <Card key={exc.id}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <p className="font-bold text-ink-primary">
                        {exc.date} ·{' '}
                        <span className="text-brand">
                          {exc.kind === 'off'
                            ? t('admin.leaveOff')
                            : `${exc.startTime} - ${exc.endTime}`}
                        </span>
                        {exc.approvalStatus && (
                          <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs uppercase text-ink-secondary">
                            {exc.approvalStatus}
                          </span>
                        )}
                      </p>
                      {exc.note && <p className="text-sm text-ink-secondary">{exc.note}</p>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {isAdmin && exc.approvalStatus === 'pending' && (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              approveMutation.mutate({
                                exceptionId: exc.id,
                                approvalStatus: 'approved',
                              })
                            }
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                            <span>Approve</span>
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              approveMutation.mutate({
                                exceptionId: exc.id,
                                approvalStatus: 'rejected',
                              })
                            }
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                            <span>Reject</span>
                          </Button>
                        </>
                      )}
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('admin.deleteExceptionAria')}
                          onClick={() => deleteMutation.mutate(exc.id)}
                        >
                          <Trash2 className="h-4 w-4 text-[#B91C1C]" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          ))}
      </div>
    </StaffLayout>
  );
}
