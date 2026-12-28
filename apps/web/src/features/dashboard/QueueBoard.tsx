import * as React from 'react';
import { FAIRNESS_POLICIES, type AppointmentStatus, type FairnessPolicy } from '@clinicq/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  History,
  PauseCircle,
  PlayCircle,
  QrCode,
  Radio,
  Search,
  SlidersHorizontal,
  StickyNote,
  UserCheck,
  UserPlus,
  UserX,
  Wifi,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { StatusBadge } from '@/components/common/StatusBadge';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { CardSkeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import type { PublicDoctorDto } from '@/features/booking/DoctorList';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatClinicTime } from '@/lib/date';
import { createClinicSocket } from '@/lib/socket';
import { playCheckInChime } from '@/lib/sound';
import { PauseQueueDialog } from './PauseQueueDialog';
import { QrCheckInDialog } from './QrCheckInDialog';
import { WalkInDialog } from './WalkInDialog';

export interface StaffQueueRowDto {
  id: string;
  tokenNo: number;
  status: AppointmentStatus;
  source: 'online' | 'walk_in';
  slotStart: string;
  slotEnd: string;
  checkedInAt: string | null;
  consultStartedAt: string | null;
  consultEndedAt: string | null;
  patientName: string;
  patientPhone: string;
}

export interface StaffQueueBoardDto {
  doctorId: string;
  doctorName: string;
  specialization: string;
  roomLabel?: string | null;
  visitDate: string;
  nowServingToken: number;
  queueStatus: 'open' | 'paused' | 'closed';
  delayNote: string | null;
  avgConsultMinutes: number;
  eventSeq?: number;
  groups: {
    inConsultation: StaffQueueRowDto | null;
    next: StaffQueueRowDto | null;
    waiting: StaffQueueRowDto[];
    done: StaffQueueRowDto[];
  };
}

function extractCheckedInIds(board: StaffQueueBoardDto): Set<string> {
  return new Set(board.groups.waiting.filter((r) => r.status === 'checked_in').map((r) => r.id));
}

export function QueueBoard() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const doctorsQuery = useQuery({
    queryKey: ['clinic-doctors', user?.clinicId],
    queryFn: () => apiFetch<{ doctors: PublicDoctorDto[] }>(`/clinics/${user!.clinicId!}/doctors`),
    enabled: Boolean(user?.clinicId),
  });

  const doctors = doctorsQuery.data?.doctors ?? [];
  const [selectedDoctorId, setSelectedDoctorId] = React.useState<string>('');
  const [socketConnected, setSocketConnected] = React.useState(false);

  React.useEffect(() => {
    if (selectedDoctorId) return;
    if (user?.role === 'doctor' && user.doctorProfile?.id) {
      setSelectedDoctorId(user.doctorProfile.id);
    } else if (doctors.length > 0) {
      setSelectedDoctorId(doctors[0]!.id);
    }
  }, [doctors, selectedDoctorId, user]);

  const activeDoctorId = selectedDoctorId || doctors[0]?.id || '';
  const activeDoctor = doctors.find((d) => d.id === activeDoctorId);

  const queueQuery = useQuery({
    queryKey: ['doctor-queue', activeDoctorId],
    queryFn: () => apiFetch<StaffQueueBoardDto>(`/queue/doctor/${activeDoctorId}/today`),
    enabled: Boolean(activeDoctorId),
    refetchInterval: socketConnected ? false : 15_000,
  });

  const [searchTerm, setSearchTerm] = React.useState('');
  const [walkInOpen, setWalkInOpen] = React.useState(false);
  const [pauseOpen, setPauseOpen] = React.useState(false);
  const [qrCheckInOpen, setQrCheckInOpen] = React.useState(false);
  const [timelineOpen, setTimelineOpen] = React.useState(false);
  const [handoverOpen, setHandoverOpen] = React.useState(false);
  const [handoverShiftLabel, setHandoverShiftLabel] = React.useState('Evening Shift');
  const [handoverSummary, setHandoverSummary] = React.useState('');
  const [handoverActionItems, setHandoverActionItems] = React.useState('');
  const [roomDialogOpen, setRoomDialogOpen] = React.useState(false);
  const [roomLabelDraft, setRoomLabelDraft] = React.useState('');
  const [overrideTarget, setOverrideTarget] = React.useState<StaffQueueRowDto | null>(null);
  const [overridePriority, setOverridePriority] = React.useState(1);
  const [overrideReason, setOverrideReason] = React.useState('');
  const [overrideReasonCode, setOverrideReasonCode] = React.useState('staff_override');
  const [noteTarget, setNoteTarget] = React.useState<StaffQueueRowDto | null>(null);
  const [adminNoteText, setAdminNoteText] = React.useState('');
  const lastSeqRef = React.useRef<number>(0);
  const prevCheckedInIds = React.useRef<Set<string> | null>(null);
  const prevDoctorIdRef = React.useRef<string>('');

  const timelineQuery = useQuery({
    queryKey: ['queue-timeline', activeDoctorId],
    queryFn: () =>
      apiFetch<{
        events: Array<{
          id: string;
          eventType: string;
          eventSeq: number;
          reasonCode: string | null;
          actorName: string | null;
          createdAt: string;
        }>;
      }>(`/queue/doctor/${activeDoctorId}/timeline`),
    enabled: timelineOpen && Boolean(activeDoctorId),
  });

  const overrideMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/queue/${overrideTarget!.id}/override`, {
        method: 'POST',
        body: {
          queuePriority: Number(overridePriority),
          reason: overrideReason.trim(),
          reasonCode: overrideReasonCode,
        },
      }),
    onSuccess: () => {
      setOverrideTarget(null);
      setOverrideReason('');
      showToast(t('dashboard.overrideSaved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const noteMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/queue/${noteTarget!.id}/note`, {
        method: 'PATCH',
        body: { adminNote: adminNoteText.trim() },
      }),
    onSuccess: () => {
      setNoteTarget(null);
      setAdminNoteText('');
      showToast(t('dashboard.noteSaved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const fairnessPolicyMutation = useMutation({
    mutationFn: (fairnessPolicy: FairnessPolicy) =>
      apiFetch(`/queue/doctor/${activeDoctorId}/policy`, {
        method: 'PATCH',
        body: { fairnessPolicy },
      }),
    onSuccess: () => {
      showToast(t('dashboard.fairnessPolicySaved'), 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const handoverQuery = useQuery({
    queryKey: ['shift-handovers', user?.clinicId],
    queryFn: () =>
      apiFetch<{
        handovers: Array<{
          id: string;
          shiftLabel: string;
          summary: string;
          openActionItems: string | null;
          pendingCountSnapshot: number;
          createdAt: string;
          author: { id: string; name: string; role: string };
        }>;
      }>('/queue/handover'),
    enabled: handoverOpen,
  });

  const createHandoverMutation = useMutation({
    mutationFn: () =>
      apiFetch('/queue/handover', {
        method: 'POST',
        body: {
          shiftLabel: handoverShiftLabel.trim(),
          summary: handoverSummary.trim(),
          openActionItems: handoverActionItems.trim() || undefined,
        },
      }),
    onSuccess: () => {
      showToast('Shift handover note logged', 'success');
      setHandoverSummary('');
      setHandoverActionItems('');
      void queryClient.invalidateQueries({ queryKey: ['shift-handovers', user?.clinicId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  const updateRoomMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/queue/doctor/${activeDoctorId}/room`, {
        method: 'PATCH',
        body: { roomLabel: roomLabelDraft.trim() || null },
      }),
    onSuccess: () => {
      showToast('Consultation room label updated', 'success');
      setRoomDialogOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('app.retry'), 'error');
    },
  });

  // Initialize checked-in IDs from REST load so the very first socket check-in plays the chime
  React.useEffect(() => {
    if (prevDoctorIdRef.current !== activeDoctorId) {
      prevDoctorIdRef.current = activeDoctorId;
      prevCheckedInIds.current = null;
    }
    if (!queueQuery.data || queueQuery.data.doctorId !== activeDoctorId) return;
    const nextIds = extractCheckedInIds(queueQuery.data);
    if (prevCheckedInIds.current === null) {
      prevCheckedInIds.current = nextIds;
      return;
    }
    const hasNewCheckIn = [...nextIds].some((id) => !prevCheckedInIds.current!.has(id));
    if (hasNewCheckIn) {
      playCheckInChime();
    }
    prevCheckedInIds.current = nextIds;
  }, [activeDoctorId, queueQuery.data]);

  const visitDate = queueQuery.data?.visitDate;

  // Live Socket.io room for doctor-day + short chime on new check-ins
  React.useEffect(() => {
    if (!activeDoctorId || !visitDate) return;
    setSocketConnected(false);
    const socket = createClinicSocket();

    const onConnect = () => {
      setSocketConnected(true);
      socket.emit('join:doctor-day', { doctorId: activeDoctorId, visitDate });
      socket.emit('sync:snapshot', { kind: 'doctor_day', doctorId: activeDoctorId });
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    };

    const onDisconnect = () => {
      setSocketConnected(false);
    };

    const onQueueUpdate = (payload: StaffQueueBoardDto) => {
      if (payload.doctorId !== activeDoctorId) return;
      if (typeof payload.eventSeq === 'number') {
        if (payload.eventSeq < lastSeqRef.current) return;
        lastSeqRef.current = payload.eventSeq;
      }
      const checkedInIds = extractCheckedInIds(payload);
      if (prevCheckedInIds.current !== null) {
        const hasNewCheckIn = [...checkedInIds].some((id) => !prevCheckedInIds.current!.has(id));
        if (hasNewCheckIn) playCheckInChime();
      }
      prevCheckedInIds.current = checkedInIds;
      queryClient.setQueryData(['doctor-queue', activeDoctorId], payload);
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('queue:updated', onQueueUpdate);
    return () => {
      setSocketConnected(false);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('queue:updated', onQueueUpdate);
      socket.disconnect();
    };
  }, [activeDoctorId, visitDate, queryClient]);

  const actionMutation = useMutation({
    mutationFn: async ({ url, successMsg }: { url: string; successMsg: string }) => {
      await apiFetch(url, { method: 'POST', body: {} });
      return successMsg;
    },
    onSuccess: (msg) => {
      showToast(msg, 'success');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', activeDoctorId] });
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('dashboard.actionFailed'), 'error');
    },
  });

  const board = queueQuery.data;
  const canCheckIn = user?.role === 'receptionist' || user?.role === 'admin';
  const isDoctor = user?.role === 'doctor';

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredWaiting = (board?.groups.waiting ?? []).filter((row) => {
    if (!normalizedSearch) return true;
    return (
      row.patientName.toLowerCase().includes(normalizedSearch) ||
      row.patientPhone.toLowerCase().includes(normalizedSearch) ||
      String(row.tokenNo) === normalizedSearch.replace('#', '')
    );
  });

  const inConsult = board?.groups.inConsultation ?? null;
  const nextUp = board?.groups.next ?? null;

  return (
    <StaffLayout>
      <div className="space-y-6 pb-28">
        {/* Header + Doctor Switcher Tabs */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-ink-primary">{t('dashboard.title')}</h1>
            {board && (
              <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-ink-secondary">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Clock className="h-4 w-4 text-brand" aria-hidden="true" />
                  {t('dashboard.avgConsult', { min: board.avgConsultMinutes })}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setRoomLabelDraft(board.roomLabel ?? '');
                    setRoomDialogOpen(true);
                  }}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-semibold text-ink-primary hover:border-brand"
                >
                  {board.roomLabel ? board.roomLabel : 'Assign Room'}
                </button>
                <span
                  className={cn(
                    'rounded-full px-2.5 py-0.5 text-xs font-bold',
                    board.queueStatus === 'paused'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-green-100 text-green-900',
                  )}
                >
                  {board.queueStatus === 'paused'
                    ? t('dashboard.pausedLabel')
                    : t('dashboard.openLabel')}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold',
                    socketConnected ? 'bg-green-50 text-green-800' : 'bg-amber-50 text-amber-800',
                  )}
                >
                  {socketConnected ? (
                    <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {socketConnected ? t('tracking.liveConnected') : t('tracking.pollingFallback')}
                  </span>
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {activeDoctorId && (canCheckIn || isDoctor) && (
              <Button variant="outline" onClick={() => setQrCheckInOpen(true)}>
                <QrCode className="h-4 w-4" aria-hidden="true" />
                <span>{canCheckIn ? t('qr.checkInButton') : 'Scan Pass'}</span>
              </Button>
            )}
            {canCheckIn && activeDoctorId && (
              <Button variant="secondary" onClick={() => setWalkInOpen(true)}>
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                <span>{t('dashboard.walkIn')}</span>
              </Button>
            )}
            {activeDoctorId && (
              <Button variant="outline" onClick={() => setTimelineOpen(true)}>
                <History className="h-4 w-4" aria-hidden="true" />
                <span>{t('dashboard.timelineButton')}</span>
              </Button>
            )}
            <Button variant="outline" onClick={() => setHandoverOpen(true)}>
              <StickyNote className="h-4 w-4" aria-hidden="true" />
              <span>Shift Handover</span>
            </Button>
            {user?.role === 'admin' && activeDoctorId && (
              <select
                aria-label={t('dashboard.fairnessPolicyLabel')}
                disabled={fairnessPolicyMutation.isPending}
                onChange={(e) => {
                  const val = e.target.value as FairnessPolicy;
                  if (val) fairnessPolicyMutation.mutate(val);
                }}
                defaultValue=""
                className="h-11 rounded-input border border-border-subtle bg-surface px-3 text-sm font-medium text-ink-primary focus:outline-none focus:ring-2 focus:ring-brand"
              >
                <option value="" disabled>
                  {t('dashboard.fairnessPolicyLabel')}
                </option>
                {FAIRNESS_POLICIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            )}
            {board &&
              (board.queueStatus === 'paused' ? (
                <Button
                  variant="outline"
                  onClick={() =>
                    actionMutation.mutate({
                      url: `/queue/doctor/${activeDoctorId}/resume`,
                      successMsg: t('dashboard.queueResumedToast'),
                    })
                  }
                >
                  <PlayCircle className="h-4 w-4 text-green-700" aria-hidden="true" />
                  <span>{t('dashboard.resumeQueue')}</span>
                </Button>
              ) : (
                <Button variant="outline" onClick={() => setPauseOpen(true)}>
                  <PauseCircle className="h-4 w-4 text-amber-700" aria-hidden="true" />
                  <span>{t('dashboard.pauseQueue')}</span>
                </Button>
              ))}
          </div>
        </div>

        {/* Doctor Tabs for Reception / Admin */}
        {!isDoctor && doctors.length > 1 && (
          <div
            className="flex gap-2 overflow-x-auto pb-1"
            role="tablist"
            aria-label={t('dashboard.doctorTabsAria')}
          >
            {doctors.map((d) => {
              const active = d.id === activeDoctorId;
              return (
                <button
                  key={d.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    prevCheckedInIds.current = null;
                    setSelectedDoctorId(d.id);
                  }}
                  className={cn(
                    'min-h-11 shrink-0 rounded-input border px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                    active
                      ? 'border-brand bg-brand text-white'
                      : 'border-border-subtle bg-surface text-ink-secondary hover:text-ink-primary',
                  )}
                >
                  {d.name}
                </button>
              );
            })}
          </div>
        )}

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

        {queueQuery.isLoading && (
          <div className="grid gap-4 md:grid-cols-2">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {queueQuery.isError && (
          <ErrorState
            message={
              queueQuery.error instanceof Error
                ? queueQuery.error.message
                : t('dashboard.loadError')
            }
            onRetry={() => void queueQuery.refetch()}
          />
        )}

        {board && (
          <>
            {/* Compact KPI Strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-card border border-border-subtle bg-surface px-4 py-3 shadow-card">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-tertiary">
                  {t('dashboard.waiting')}
                </p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink-primary">
                  {board.groups.waiting.length}
                </p>
              </div>
              <div className="rounded-card border border-purple-200 bg-purple-50/50 px-4 py-3 shadow-card">
                <p className="text-xs font-semibold uppercase tracking-wide text-purple-800">
                  {t('dashboard.inConsultation')}
                </p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-purple-900">
                  {board.nowServingToken > 0 ? `#${board.nowServingToken}` : '—'}
                </p>
              </div>
              <div className="rounded-card border border-green-200 bg-green-50/50 px-4 py-3 shadow-card">
                <p className="text-xs font-semibold uppercase tracking-wide text-green-800">
                  {t('dashboard.done')}
                </p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-green-900">
                  {board.groups.done.length}
                </p>
              </div>
              <div className="rounded-card border border-brand-border bg-brand-soft/40 px-4 py-3 shadow-card">
                <p className="text-xs font-semibold uppercase tracking-wide text-brand">
                  {t('tracking.estimatedWait')}
                </p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-brand">
                  {board.avgConsultMinutes}m
                </p>
              </div>
            </div>

            {/* Top Pair: In Consultation + Next Up */}
            <div className="grid gap-4 md:grid-cols-2">
              <Card className="border-purple-200 border-l-4 border-l-purple-600 bg-purple-50/30">
                <CardHeader>
                  <CardTitle className="flex items-center justify-between text-base">
                    <span>{t('dashboard.inConsultation')}</span>
                    <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-xs font-bold uppercase text-purple-800">
                      {board.nowServingToken > 0
                        ? t('dashboard.nowServingBadge', { token: board.nowServingToken })
                        : '—'}
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {inConsult ? (
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-2xl font-extrabold tabular-nums text-ink-primary">
                          {t('booking.tokenLabel', { token: inConsult.tokenNo })}
                        </p>
                        <p className="text-base font-semibold text-ink-primary">
                          {inConsult.patientName}
                        </p>
                        <p className="text-sm text-ink-secondary">{inConsult.patientPhone}</p>
                      </div>
                      <StatusBadge status={inConsult.status} />
                    </div>
                  ) : (
                    <p className="text-sm text-ink-secondary">{t('dashboard.emptyQueue')}</p>
                  )}
                </CardContent>
              </Card>

              <Card className="border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/30">
                <CardHeader>
                  <CardTitle className="text-base">{t('dashboard.nextUp')}</CardTitle>
                </CardHeader>
                <CardContent>
                  {nextUp ? (
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-2xl font-extrabold tabular-nums text-ink-primary">
                          {t('booking.tokenLabel', { token: nextUp.tokenNo })}
                        </p>
                        <p className="text-base font-semibold text-ink-primary">
                          {nextUp.patientName}
                        </p>
                        <p className="text-sm text-ink-secondary">
                          {t('dashboard.slotTimeLabel', {
                            time: formatClinicTime(nextUp.slotStart, 'Asia/Kolkata', i18n.language),
                          })}
                        </p>
                      </div>
                      <StatusBadge status={nextUp.status} />
                    </div>
                  ) : (
                    <p className="text-sm text-ink-secondary">{t('dashboard.emptyQueue')}</p>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Waiting & Check-In Search */}
            <Card>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle>
                  {t('dashboard.waiting')} ({board.groups.waiting.length})
                </CardTitle>
                <div className="relative w-full sm:w-96">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-tertiary"
                    aria-hidden="true"
                  />
                  <Input
                    aria-label={t('dashboard.searchPlaceholder')}
                    placeholder={t('dashboard.searchPlaceholder')}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </CardHeader>
              <CardContent>
                {filteredWaiting.length === 0 ? (
                  <p className="py-4 text-center text-sm text-ink-secondary">
                    {t('dashboard.emptyQueue')}
                  </p>
                ) : (
                  <div className="divide-y divide-border-subtle">
                    {filteredWaiting.map((row) => (
                      <div
                        key={row.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                      >
                        <div className="flex items-center gap-3">
                          <span className="inline-flex h-11 w-12 items-center justify-center rounded-input bg-muted text-base font-extrabold tabular-nums text-ink-primary">
                            #{row.tokenNo}
                          </span>
                          <div>
                            <p className="font-semibold text-ink-primary">
                              {row.patientName}{' '}
                              {row.source === 'walk_in' && (
                                <span className="ml-1 rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand">
                                  {t('dashboard.walkInBadge')}
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-ink-secondary">
                              {row.patientPhone} ·{' '}
                              {formatClinicTime(row.slotStart, 'Asia/Kolkata', i18n.language)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={row.status} />
                          {(row.status === 'booked' || row.status === 'checked_in') && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t('dashboard.noteTitle')}
                                onClick={() => {
                                  setNoteTarget(row);
                                  setAdminNoteText('');
                                }}
                              >
                                <StickyNote className="h-4 w-4" aria-hidden="true" />
                              </Button>
                              {(user?.permissions?.canOverrideQueue ?? user?.role === 'admin') && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  aria-label={t('dashboard.overrideTitle')}
                                  onClick={() => {
                                    setOverrideTarget(row);
                                    setOverridePriority(1);
                                    setOverrideReason('');
                                  }}
                                >
                                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              )}
                            </>
                          )}
                          {canCheckIn && row.status === 'booked' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                actionMutation.mutate({
                                  url: `/queue/${row.id}/check-in`,
                                  successMsg: t('dashboard.checkedInToast', { token: row.tokenNo }),
                                })
                              }
                            >
                              <UserCheck className="h-4 w-4" aria-hidden="true" />
                              <span>{t('dashboard.checkIn')}</span>
                            </Button>
                          )}
                          {(row.status === 'booked' || row.status === 'checked_in') && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-[#B91C1C] hover:bg-red-50"
                              onClick={() =>
                                actionMutation.mutate({
                                  url: `/queue/${row.id}/no-show`,
                                  successMsg: t('dashboard.noShowToast', { token: row.tokenNo }),
                                })
                              }
                            >
                              {t('dashboard.noShow')}
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Done */}
            <Card>
              <CardHeader>
                <CardTitle>
                  {t('dashboard.done')} ({board.groups.done.length})
                </CardTitle>
              </CardHeader>
              <CardContent>
                {board.groups.done.length === 0 ? (
                  <p className="text-sm text-ink-secondary">{t('dashboard.emptyQueue')}</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {board.groups.done.map((row) => (
                      <div
                        key={row.id}
                        className="flex items-center justify-between rounded-input border border-border-subtle px-3.5 py-2.5"
                      >
                        <div>
                          <span className="font-bold tabular-nums text-ink-primary">
                            #{row.tokenNo}
                          </span>{' '}
                          <span className="text-sm font-medium text-ink-primary">
                            {row.patientName}
                          </span>
                        </div>
                        <StatusBadge status={row.status} />
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Fixed Call-Next Action Bar */}
      {board && (
        <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-border-subtle bg-surface/95 px-4 py-3 shadow-elevated backdrop-blur lg:left-64">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <div className="hidden text-sm font-medium text-ink-secondary sm:block">
              {inConsult
                ? t('dashboard.footerActive', {
                    token: inConsult.tokenNo,
                    name: inConsult.patientName,
                  })
                : nextUp
                  ? t('dashboard.footerNext', {
                      token: nextUp.tokenNo,
                      name: nextUp.patientName,
                    })
                  : t('dashboard.footerIdle')}
            </div>

            <div className="flex flex-1 flex-wrap justify-end gap-2.5 sm:flex-initial">
              {isDoctor && (
                <>
                  <Button
                    size="lg"
                    disabled={!nextUp || Boolean(inConsult) || board.queueStatus === 'paused'}
                    loading={actionMutation.isPending}
                    onClick={() =>
                      actionMutation.mutate({
                        url: `/queue/doctor/${activeDoctorId}/call-next`,
                        successMsg: nextUp
                          ? t('dashboard.calledToast', { token: nextUp.tokenNo })
                          : t('dashboard.calledNextFallback'),
                      })
                    }
                  >
                    <PlayCircle className="h-5 w-5" aria-hidden="true" />
                    <span>{t('dashboard.callNext')}</span>
                  </Button>

                  <Button
                    size="lg"
                    variant="secondary"
                    disabled={!inConsult}
                    loading={actionMutation.isPending}
                    onClick={() =>
                      inConsult &&
                      actionMutation.mutate({
                        url: `/queue/${inConsult.id}/complete`,
                        successMsg: t('dashboard.completedToast', { token: inConsult.tokenNo }),
                      })
                    }
                  >
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                    <span>{t('dashboard.complete')}</span>
                  </Button>
                </>
              )}

              <Button
                size="lg"
                variant="danger"
                disabled={!nextUp}
                loading={actionMutation.isPending}
                onClick={() =>
                  nextUp &&
                  actionMutation.mutate({
                    url: `/queue/${nextUp.id}/no-show`,
                    successMsg: t('dashboard.noShowToast', { token: nextUp.tokenNo }),
                  })
                }
              >
                <UserX className="h-5 w-5" aria-hidden="true" />
                <span>{t('dashboard.noShow')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {activeDoctorId && (
        <>
          <WalkInDialog
            open={walkInOpen}
            onClose={() => setWalkInOpen(false)}
            doctorId={activeDoctorId}
            doctorName={activeDoctor?.name ?? t('booking.confirmDoctor')}
          />
          <PauseQueueDialog
            open={pauseOpen}
            onClose={() => setPauseOpen(false)}
            doctorId={activeDoctorId}
          />
          <QrCheckInDialog
            open={qrCheckInOpen}
            onClose={() => setQrCheckInOpen(false)}
            doctorId={activeDoctorId}
            canCheckIn={canCheckIn}
          />
          <Dialog
            open={Boolean(overrideTarget)}
            onClose={() => setOverrideTarget(null)}
            title={t('dashboard.overrideTitle')}
            description={
              overrideTarget ? `#${overrideTarget.tokenNo} · ${overrideTarget.patientName}` : ''
            }
          >
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (overrideReason.trim()) overrideMutation.mutate();
              }}
            >
              <div className="space-y-1">
                <label htmlFor="override-prio" className="text-xs font-semibold text-ink-secondary">
                  {t('dashboard.priorityLabel')}
                </label>
                <Input
                  id="override-prio"
                  type="number"
                  min={0}
                  max={100}
                  value={overridePriority}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setOverridePriority(Number.isFinite(val) ? Math.min(100, Math.max(0, val)) : 1);
                  }}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="override-code" className="text-xs font-semibold text-ink-secondary">
                  {t('dashboard.reasonCodeLabel')}
                </label>
                <select
                  id="override-code"
                  value={overrideReasonCode}
                  onChange={(e) => setOverrideReasonCode(e.target.value)}
                  className="h-11 w-full rounded-input border border-border-strong bg-surface px-3 text-sm text-ink-primary"
                >
                  <option value="staff_override">staff_override</option>
                  <option value="senior_citizen">senior_citizen</option>
                  <option value="emergency_triage">emergency_triage</option>
                  <option value="vip_medical">vip_medical</option>
                  <option value="doctor_request">doctor_request</option>
                </select>
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="override-reason"
                  className="text-xs font-semibold text-ink-secondary"
                >
                  {t('dashboard.overrideReasonLabel')}
                </label>
                <Input
                  id="override-reason"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  required
                  minLength={3}
                  placeholder={t('dashboard.overrideReasonPlaceholder')}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOverrideTarget(null)}>
                  {t('app.cancel')}
                </Button>
                <Button type="submit" loading={overrideMutation.isPending}>
                  {t('dashboard.applyOverride')}
                </Button>
              </div>
            </form>
          </Dialog>
          <Dialog
            open={Boolean(noteTarget)}
            onClose={() => setNoteTarget(null)}
            title={t('dashboard.noteTitle')}
            description={noteTarget ? `#${noteTarget.tokenNo} · ${noteTarget.patientName}` : ''}
          >
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                noteMutation.mutate();
              }}
            >
              <div className="space-y-1">
                <label
                  htmlFor="queue-admin-note"
                  className="text-xs font-semibold text-ink-secondary"
                >
                  {t('dashboard.noteLabel')}
                </label>
                <Input
                  id="queue-admin-note"
                  value={adminNoteText}
                  onChange={(e) => setAdminNoteText(e.target.value)}
                  maxLength={300}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setNoteTarget(null)}>
                  {t('app.cancel')}
                </Button>
                <Button type="submit" loading={noteMutation.isPending}>
                  {t('app.save')}
                </Button>
              </div>
            </form>
          </Dialog>
          <Dialog
            open={timelineOpen}
            onClose={() => setTimelineOpen(false)}
            title={t('dashboard.timelineTitle')}
            className="max-w-lg"
          >
            <div className="max-h-80 space-y-2 overflow-y-auto pr-1 text-sm">
              {(timelineQuery.data?.events.length ?? 0) === 0 ? (
                <p className="text-ink-secondary">{t('dashboard.timelineEmpty')}</p>
              ) : (
                timelineQuery.data?.events.map((ev) => (
                  <div key={ev.id} className="rounded-input border border-slate-200 p-2.5">
                    <div className="flex items-center justify-between gap-2 font-semibold text-ink-primary">
                      <span>
                        #{ev.eventSeq} · {ev.eventType}
                      </span>
                      <span className="text-xs font-normal text-ink-secondary">
                        {new Date(ev.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    {(ev.actorName || ev.reasonCode) && (
                      <p className="text-xs text-ink-secondary">
                        {ev.actorName ?? ''} {ev.reasonCode ? `· ${ev.reasonCode}` : ''}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </Dialog>
          <Dialog
            open={roomDialogOpen}
            onClose={() => setRoomDialogOpen(false)}
            title="Consultation Room Assignment"
          >
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                updateRoomMutation.mutate();
              }}
            >
              <Input
                placeholder="e.g. Room 101"
                value={roomLabelDraft}
                onChange={(e) => setRoomLabelDraft(e.target.value)}
                maxLength={40}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setRoomDialogOpen(false)}>
                  {t('app.cancel')}
                </Button>
                <Button type="submit" loading={updateRoomMutation.isPending}>
                  {t('app.save')}
                </Button>
              </div>
            </form>
          </Dialog>
          <Dialog
            open={handoverOpen}
            onClose={() => setHandoverOpen(false)}
            title="Receptionist Shift Handover Log"
            className="max-w-lg"
          >
            <div className="space-y-4">
              <form
                className="space-y-3 rounded-input border border-slate-200 bg-slate-50 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  createHandoverMutation.mutate();
                }}
              >
                <Input
                  value={handoverShiftLabel}
                  onChange={(e) => setHandoverShiftLabel(e.target.value)}
                  placeholder="Shift label (e.g. Morning -> Evening)"
                  required
                />
                <Input
                  value={handoverSummary}
                  onChange={(e) => setHandoverSummary(e.target.value)}
                  placeholder="Summary of queue status, walk-ins, delays..."
                  required
                  minLength={5}
                />
                <Input
                  value={handoverActionItems}
                  onChange={(e) => setHandoverActionItems(e.target.value)}
                  placeholder="Open action items for incoming desk (optional)"
                />
                <Button type="submit" size="sm" loading={createHandoverMutation.isPending}>
                  Save Handover Note
                </Button>
              </form>
              <div className="max-h-60 space-y-2 overflow-y-auto text-sm">
                {handoverQuery.data?.handovers.map((h) => (
                  <div key={h.id} className="rounded-input border border-slate-200 p-3">
                    <div className="flex items-center justify-between gap-2 font-semibold text-ink-primary">
                      <span>{h.shiftLabel}</span>
                      <span className="text-xs text-ink-secondary">
                        {h.pendingCountSnapshot} waiting ·{' '}
                        {new Date(h.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-1 text-ink-primary">{h.summary}</p>
                    {h.openActionItems && (
                      <p className="mt-1 text-xs text-amber-800">Action: {h.openActionItems}</p>
                    )}
                    <p className="mt-1 text-[11px] text-ink-tertiary">
                      Logged by {h.author.name} ({h.author.role})
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </Dialog>
        </>
      )}
    </StaffLayout>
  );
}
