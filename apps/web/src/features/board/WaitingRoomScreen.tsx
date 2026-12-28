import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PauseCircle, Radio, ShieldCheck, Stethoscope, Volume2, VolumeX, Wifi } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/cn';
import { createClinicSocket } from '@/lib/socket';

interface WaitingBoardDto {
  eventSeq?: number;
  clinic: {
    name: string;
    slug: string;
    timezone: string;
    visitDate: string;
  };
  doctors: Array<{
    doctorId: string;
    doctorName: string;
    specialization: string;
    roomLabel?: string | null;
    nowServingToken: number;
    queueStatus: 'open' | 'paused' | 'closed';
    delayNote: string | null;
  }>;
}

export function WaitingRoomScreen() {
  const { clinicSlug = 'deccan-care-banjara-hills' } = useParams();
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [connected, setConnected] = React.useState(false);
  const [voiceEnabled, setVoiceEnabled] = React.useState(false);
  const [nowClock, setNowClock] = React.useState(() => new Date());
  const lastSeqRef = React.useRef<number>(0);
  const lastSpokenTokensRef = React.useRef<Record<string, number>>({});

  React.useEffect(() => {
    const id = window.setInterval(() => setNowClock(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const query = useQuery({
    queryKey: ['public-board', clinicSlug],
    queryFn: () => apiFetch<WaitingBoardDto>(`/board/${encodeURIComponent(clinicSlug)}`),
    refetchInterval: connected ? false : 15_000,
  });

  // Live Socket.io updates with auto-reconnect
  React.useEffect(() => {
    const socket = createClinicSocket({ boardSlug: clinicSlug });

    const onConnect = () => {
      setConnected(true);
      socket.emit('join:board', { clinicSlug });
      socket.emit('sync:snapshot', { kind: 'board', clinicSlug });
      void queryClient.invalidateQueries({ queryKey: ['public-board', clinicSlug] });
    };

    const onDisconnect = () => setConnected(false);

    const onBoardUpdate = (payload: WaitingBoardDto) => {
      if (payload.clinic.slug === clinicSlug) {
        if (typeof payload.eventSeq === 'number') {
          if (payload.eventSeq < lastSeqRef.current) return;
          lastSeqRef.current = payload.eventSeq;
        }
        queryClient.setQueryData(['public-board', clinicSlug], payload);
      }
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('board:updated', onBoardUpdate);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('board:updated', onBoardUpdate);
      socket.disconnect();
    };
  }, [clinicSlug, queryClient]);

  // Daily reload to clear stale TV/kiosk browser state once every 24 hours
  React.useEffect(() => {
    const timer = window.setInterval(
      () => {
        window.location.reload();
      },
      24 * 60 * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, []);

  // Opt-in multilingual Web Speech token announcement (privacy-safe: token # & doctor only)
  React.useEffect(() => {
    const doctors = query.data?.doctors;
    if (!doctors) return;

    for (const doc of doctors) {
      const prev = lastSpokenTokensRef.current[doc.doctorId];
      if (
        voiceEnabled &&
        prev !== undefined &&
        doc.nowServingToken > 0 &&
        doc.nowServingToken !== prev &&
        typeof window !== 'undefined' &&
        'speechSynthesis' in window
      ) {
        try {
          const utterance = new SpeechSynthesisUtterance(
            t('board.voiceAnnouncement', {
              token: doc.nowServingToken,
              doctor: doc.doctorName,
            }),
          );
          utterance.lang =
            i18n.language === 'te' ? 'te-IN' : i18n.language === 'hi' ? 'hi-IN' : 'en-IN';
          window.speechSynthesis.speak(utterance);
        } catch {
          // Ignore browser speech synthesis failures
        }
      }
      lastSpokenTokensRef.current[doc.doctorId] = doc.nowServingToken;
    }
  }, [i18n.language, query.data?.doctors, t, voiceEnabled]);

  const clinicTz = query.data?.clinic.timezone ?? 'Asia/Kolkata';
  const clockStr = new Intl.DateTimeFormat(i18n.language, {
    timeZone: clinicTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(nowClock);

  return (
    <div
      className="flex min-h-screen flex-col bg-slate-950 text-white"
      style={{
        backgroundImage:
          'radial-gradient(at 20% 0%, rgba(15, 118, 110, 0.18) 0px, transparent 55%), radial-gradient(at 85% 95%, rgba(20, 184, 166, 0.12) 0px, transparent 50%)',
      }}
    >
      <header className="border-b border-slate-800/80 bg-slate-950/70 px-6 py-5 backdrop-blur-md sm:px-10">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <ClinicQLogo size="md" className="[&_span]:text-white" />
            <div className="border-l border-slate-700 pl-4">
              <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                {query.data?.clinic.name ?? t('board.title')}
              </h1>
              <p className="text-sm text-slate-300">{t('board.title')}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setVoiceEnabled((v) => !v)}
              className="border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
              aria-pressed={voiceEnabled}
            >
              {voiceEnabled ? (
                <Volume2 className="h-4 w-4 text-teal-400" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-400" aria-hidden="true" />
              )}
              <span>{voiceEnabled ? t('board.voiceOn') : t('board.voiceOff')}</span>
            </Button>
            <span className="hidden rounded-lg border border-slate-800 bg-slate-900/90 px-3.5 py-1.5 text-sm font-bold tabular-nums text-slate-200 sm:inline-block">
              {clockStr}
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-semibold',
                connected
                  ? 'border-emerald-800/80 bg-emerald-950/90 text-emerald-300'
                  : 'border-amber-800/80 bg-amber-950/90 text-amber-300',
              )}
            >
              {connected ? (
                <Radio className="h-4 w-4 animate-pulse" aria-hidden="true" />
              ) : (
                <Wifi className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{connected ? t('board.live') : t('board.reconnecting')}</span>
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 p-6 sm:p-10" aria-live="polite">
        {query.isLoading && (
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            <CardSkeleton />
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {query.isError && (
          <ErrorState
            message={query.error instanceof Error ? query.error.message : t('board.loadError')}
            onRetry={() => void query.refetch()}
          />
        )}

        {query.data &&
          (query.data.doctors.length === 0 ? (
            <EmptyState
              dark
              title={t('board.noDoctors')}
              icon={<Stethoscope className="h-6 w-6" aria-hidden="true" />}
            />
          ) : (
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {query.data.doctors.map((doc) => (
                <Card
                  key={doc.doctorId}
                  className="border-slate-800 bg-slate-900 text-white shadow-elevated"
                >
                  <CardContent className="flex flex-col justify-between space-y-6 p-8">
                    <div>
                      <h2 className="text-2xl font-bold text-white sm:text-3xl">
                        {doc.doctorName}
                      </h2>
                      <p className="mt-1 text-base font-medium text-teal-300">
                        {doc.specialization}
                        {doc.roomLabel ? ` · ${doc.roomLabel}` : ''}
                      </p>
                    </div>

                    <div className="rounded-card border border-teal-500/30 bg-slate-950 py-8 text-center">
                      <p className="text-sm font-bold uppercase tracking-widest text-teal-300">
                        {t('board.title')}
                      </p>
                      <p className="mt-2 text-7xl font-black tabular-nums tracking-tight text-white sm:text-8xl">
                        {doc.nowServingToken > 0 ? `#${doc.nowServingToken}` : '—'}
                      </p>
                    </div>

                    {doc.queueStatus === 'paused' && (
                      <div className="flex items-center justify-center gap-2 rounded-input bg-amber-950/80 px-4 py-2.5 text-base font-semibold text-amber-200">
                        <PauseCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>{doc.delayNote ?? t('dashboard.pausedLabel')}</span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          ))}
      </main>

      <footer className="border-t border-slate-800 px-6 py-4 text-center text-sm text-slate-400">
        <span className="inline-flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-teal-400" aria-hidden="true" />
          {t('board.privacyNote')}
        </span>
      </footer>
    </div>
  );
}
