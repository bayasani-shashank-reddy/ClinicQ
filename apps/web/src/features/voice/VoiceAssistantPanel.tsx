import * as React from 'react';
import {
  localeToVoiceLanguage,
  voiceLanguageToLocale,
  type VoiceAppointmentSummary,
  type VoiceConfirmationCard,
  type VoiceContext,
  type VoiceLanguage,
  type VoiceResolveRequest,
  type VoiceResolveResponse,
  type VoiceSlotOption,
} from '@clinicq/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Mic,
  MicOff,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { QrPassCard } from '@/components/common/QrPassCard';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import type { BookedAppointmentDto } from '@/features/booking/ConfirmSheet';
import { ApiError, apiFetch } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatClinicDate, formatClinicTime } from '@/lib/date';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakReply,
  startSpeechRecognition,
  stopSpeaking,
  type SpeechErrorCode,
} from './speech';
import {
  readVoiceConsent,
  VoiceConsentDialog,
  writeVoiceConsent,
} from './VoiceConsentDialog';

const VOICE_LANG_OPTIONS: Array<{ code: VoiceLanguage; label: string; native: string }> = [
  { code: 'en-IN', label: 'EN', native: 'English (India)' },
  { code: 'te-IN', label: 'తె', native: 'తెలుగు' },
  { code: 'hi-IN', label: 'हि', native: 'हिन्दी' },
];

type MicState = 'idle' | 'listening' | 'processing' | 'error';

interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  response?: VoiceResolveResponse;
  booked?: BookedAppointmentDto & { refCode?: string | null };
  error?: string;
}

export function VoiceAssistantPanel() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();

  const [open, setOpen] = React.useState(false);
  const [voiceLang, setVoiceLang] = React.useState<VoiceLanguage>(() =>
    localeToVoiceLanguage(i18n.resolvedLanguage ?? i18n.language),
  );
  const [speakEnabled, setSpeakEnabled] = React.useState(true);
  const [consentGranted, setConsentGranted] = React.useState<boolean>(() => readVoiceConsent());
  const [consentDialogOpen, setConsentDialogOpen] = React.useState(false);

  const [micState, setMicState] = React.useState<MicState>('idle');
  const [speechError, setSpeechError] = React.useState<SpeechErrorCode | null>(null);
  const [transcript, setTranscript] = React.useState('');
  const [messages, setMessages] = React.useState<AssistantMessage[]>([]);
  const [context, setContext] = React.useState<VoiceContext>({});
  const [pendingConfirmation, setPendingConfirmation] =
    React.useState<VoiceConfirmationCard | null>(null);
  const [confirmedBooking, setConfirmedBooking] = React.useState<
    (BookedAppointmentDto & { refCode?: string | null }) | null
  >(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [alternativeSlots, setAlternativeSlots] = React.useState<VoiceSlotOption[]>([]);
  const [isSending, setIsSending] = React.useState(false);
  const [isConfirming, setIsConfirming] = React.useState(false);

  const recognitionRef = React.useRef<{ stop: () => void; abort: () => void } | null>(null);
  const submittingConfirmRef = React.useRef(false);
  const scrollEndRef = React.useRef<HTMLDivElement | null>(null);
  const speechSupported = isSpeechRecognitionSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  // Keep voiceLang synced when user changes app language toggle
  React.useEffect(() => {
    const mapped = localeToVoiceLanguage(i18n.resolvedLanguage ?? i18n.language);
    setVoiceLang(mapped);
  }, [i18n.resolvedLanguage, i18n.language]);

  // Seed clinic/doctor context passively from booking route URL when panel opens
  React.useEffect(() => {
    if (!open) return;
    const match = location.pathname.match(/\/book\/([^/]+)(?:\/doctor\/([^/]+))?/);
    if (match) {
      const [, routeClinicId, routeDoctorId] = match;
      setContext((prev) => ({
        ...prev,
        ...(routeClinicId && !prev.clinicId ? { clinicId: routeClinicId } : {}),
        ...(routeDoctorId && !prev.doctorId ? { doctorId: routeDoctorId } : {}),
      }));
    }
  }, [open, location.pathname]);

  React.useEffect(() => {
    if (typeof scrollEndRef.current?.scrollIntoView === 'function') {
      scrollEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [messages.length, pendingConfirmation, confirmedBooking, alternativeSlots.length]);

  // Stop recognition & speech on unmount
  React.useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const handleLanguageChange = async (next: VoiceLanguage) => {
    setVoiceLang(next);
    const shortLocale = voiceLanguageToLocale(next);
    await i18n.changeLanguage(shortLocale);
    if (user?.role === 'patient') {
      void apiFetch('/auth/me/preferences', {
        method: 'PATCH',
        body: { preferredLocale: shortLocale },
      }).catch(() => undefined);
    }
  };

  const errorMessageForSpeech = (code: SpeechErrorCode): string => {
    switch (code) {
      case 'unsupported':
        return t('voice.errorUnsupported');
      case 'permission_denied':
        return t('voice.errorPermissionDenied');
      case 'no_speech':
        return t('voice.errorNoSpeech');
      case 'network':
        return t('voice.errorNetwork');
      case 'audio_capture':
        return t('voice.errorAudioCapture');
      case 'aborted':
        return '';
      default:
        return t('voice.errorUnknown');
    }
  };

  const pushMessage = (msg: AssistantMessage) => {
    setMessages((prev) => [...prev.slice(-19), msg]);
  };

  const resolveTurn = async (
    payload: Omit<VoiceResolveRequest, 'language' | 'context'>,
    displayUserText?: string,
  ) => {
    setIsSending(true);
    setActionError(null);
    setAlternativeSlots([]);
    setConfirmedBooking(null);
    if (displayUserText) {
      pushMessage({ id: crypto.randomUUID(), role: 'user', text: displayUserText });
    }
    try {
      const res = await apiFetch<VoiceResolveResponse>('/voice/resolve', {
        method: 'POST',
        body: {
          ...payload,
          language: voiceLang,
          context,
        },
      });
      setContext(res.nextContext);
      setPendingConfirmation(res.confirmation);
      setAlternativeSlots(res.alternativeSlots);
      pushMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        text: res.reply,
        response: res,
      });

      // Best-effort soft hold for booking confirmation
      if (res.confirmation?.action === 'book' && user?.role === 'patient') {
        void apiFetch('/slots/hold', {
          method: 'POST',
          body: {
            doctorId: res.confirmation.doctor.id,
            slotStart: res.confirmation.slotStart,
          },
        }).catch(() => undefined);
      }

      speakReply(res.spokenReply || res.reply, res.language, speakEnabled);
      setMicState('idle');
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t('voice.resolveFailed');
      pushMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        text: msg,
        error: msg,
      });
      setMicState('error');
    } finally {
      setIsSending(false);
    }
  };

  const handleSubmitText = () => {
    const clean = transcript.trim();
    if (!clean || isSending) return;
    setTranscript('');
    setSpeechError(null);
    void resolveTurn({ text: clean }, clean);
  };

  const beginListening = () => {
    setSpeechError(null);
    if (!speechSupported) {
      setSpeechError('unsupported');
      setMicState('error');
      return;
    }

    recognitionRef.current?.abort();
    const session = startSpeechRecognition(voiceLang, {
      onStart: () => {
        setMicState('listening');
        setSpeechError(null);
      },
      onInterim: (text) => {
        setTranscript(text);
      },
      onFinal: (text) => {
        setTranscript(text);
      },
      onError: (code) => {
        if (code === 'aborted') {
          setMicState('idle');
          return;
        }
        setSpeechError(code);
        setMicState('error');
      },
      onEnd: () => {
        setMicState((prev) => (prev === 'listening' ? 'idle' : prev));
      },
    });
    recognitionRef.current = session;
  };

  const handleMicToggle = () => {
    if (micState === 'listening') {
      recognitionRef.current?.stop();
      setMicState('idle');
      return;
    }
    if (!speechSupported) {
      setSpeechError('unsupported');
      setMicState('error');
      return;
    }
    if (!consentGranted) {
      setConsentDialogOpen(true);
      return;
    }
    beginListening();
  };

  const handleCancelListening = () => {
    recognitionRef.current?.abort();
    stopSpeaking();
    setMicState('idle');
    setSpeechError(null);
    setTranscript('');
  };

  const handleCancelConfirmation = () => {
    if (!pendingConfirmation) return;
    if (pendingConfirmation.action === 'book' && user?.role === 'patient') {
      void apiFetch('/slots/hold', {
        method: 'DELETE',
        body: {
          doctorId: pendingConfirmation.doctor.id,
          slotStart: pendingConfirmation.slotStart,
        },
      }).catch(() => undefined);
    }
    setPendingConfirmation(null);
    setActionError(null);
    pushMessage({
      id: crypto.randomUUID(),
      role: 'assistant',
      text: t('voice.actionCancelled'),
    });
  };

  const handleExecuteConfirmation = async () => {
    if (!pendingConfirmation || submittingConfirmRef.current || isConfirming) return;
    if (!user || user.role !== 'patient') {
      showToast(t('booking.signInToBook'), 'info');
      void navigate(`/login?redirect=${encodeURIComponent(location.pathname)}`);
      return;
    }

    // Synchronous double-tap guard + stable idempotencyKey per confirmation card
    submittingConfirmRef.current = true;
    setIsConfirming(true);
    setActionError(null);

    try {
      if (pendingConfirmation.action === 'book') {
        const res = await apiFetch<{
          appointment: BookedAppointmentDto & { refCode?: string | null };
        }>('/appointments', {
          method: 'POST',
          headers: { 'Idempotency-Key': pendingConfirmation.idempotencyKey },
          body: {
            doctorId: pendingConfirmation.doctor.id,
            slotStart: pendingConfirmation.slotStart,
            ...(pendingConfirmation.service ? { serviceId: pendingConfirmation.service.id } : {}),
          },
        });
        setConfirmedBooking(res.appointment);
        setPendingConfirmation(null);
        const successMsg = t('voice.bookingSuccess', {
          token: res.appointment.tokenNo,
          ref: res.appointment.refCode ?? '',
        });
        pushMessage({
          id: crypto.randomUUID(),
          role: 'assistant',
          text: successMsg,
          booked: res.appointment,
        });
        speakReply(successMsg, voiceLang, speakEnabled);
        void queryClient.invalidateQueries({ queryKey: ['doctor-slots'] });
        void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
        void queryClient.invalidateQueries({ queryKey: ['queue-mine'] });
      } else if (pendingConfirmation.action === 'cancel' && pendingConfirmation.appointmentId) {
        await apiFetch(`/appointments/${pendingConfirmation.appointmentId}/cancel`, {
          method: 'PATCH',
          body: { reason: 'Cancelled via ClinicQ assistant' },
        });
        setPendingConfirmation(null);
        const successMsg = t('appointments.cancelledToast');
        pushMessage({ id: crypto.randomUUID(), role: 'assistant', text: successMsg });
        speakReply(successMsg, voiceLang, speakEnabled);
        void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
        void queryClient.invalidateQueries({ queryKey: ['doctor-slots'] });
      } else if (
        pendingConfirmation.action === 'reschedule' &&
        pendingConfirmation.appointmentId
      ) {
        const res = await apiFetch<{
          appointment: BookedAppointmentDto & { refCode?: string | null };
        }>(`/appointments/${pendingConfirmation.appointmentId}/reschedule`, {
          method: 'PATCH',
          body: { slotStart: pendingConfirmation.slotStart },
        });
        setConfirmedBooking(res.appointment);
        setPendingConfirmation(null);
        const successMsg = t('voice.rescheduleSuccess', { token: res.appointment.tokenNo });
        pushMessage({
          id: crypto.randomUUID(),
          role: 'assistant',
          text: successMsg,
          booked: res.appointment,
        });
        speakReply(successMsg, voiceLang, speakEnabled);
        void queryClient.invalidateQueries({ queryKey: ['my-appointments'] });
        void queryClient.invalidateQueries({ queryKey: ['doctor-slots'] });
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t('booking.bookingFailed');
      setActionError(msg);
      // Fetch real alternative slots on booking/reschedule conflict
      if (pendingConfirmation.action === 'book' || pendingConfirmation.action === 'reschedule') {
        try {
          const alt = await apiFetch<{ slots: VoiceSlotOption[]; timezone: string }>(
            `/doctors/${pendingConfirmation.doctor.id}/slots?date=${pendingConfirmation.date}`,
          );
          const open = alt.slots
            .filter(
              (s) =>
                (s as unknown as { status?: string }).status === 'available' &&
                s.slotStart !== pendingConfirmation.slotStart,
            )
            .slice(0, 6)
            .map((s) => ({
              slotStart: s.slotStart,
              slotEnd: s.slotEnd,
              tokenNo: s.tokenNo,
              visitDate: pendingConfirmation.date,
              timezone: alt.timezone,
            }));
          setAlternativeSlots(open);
        } catch {
          // ignore alternative load failure
        }
      }
    } finally {
      submittingConfirmRef.current = false;
      setIsConfirming(false);
    }
  };

  const handleRevokeConsent = () => {
    writeVoiceConsent(false);
    setConsentGranted(false);
    handleCancelListening();
    showToast(t('voice.consentRevoked'), 'info');
  };

  const handleSelectAppointmentAction = (
    appt: VoiceAppointmentSummary,
    action: 'cancel' | 'reschedule',
  ) => {
    const text =
      action === 'cancel'
        ? `Cancel ${appt.refCode ?? appt.doctorName}`
        : `Reschedule ${appt.refCode ?? appt.doctorName}`;
    void resolveTurn(
      {
        text,
        selection: { appointmentId: appt.id },
      },
      text,
    );
  };

  const handlePanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (micState === 'listening') {
        handleCancelListening();
      } else {
        setOpen(false);
      }
    }
  };

  if (!open) {
    return (
      <div className="fixed bottom-20 right-4 z-40 sm:right-6">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t('voice.openAssistant')}
          data-testid="voice-assistant-trigger"
          className="inline-flex min-h-12 items-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-elevated transition-transform hover:scale-[1.02] hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
        >
          <Mic className="h-4 w-4" aria-hidden="true" />
          <span>{t('voice.triggerLabel')}</span>
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label={t('voice.panelTitle')}
      data-testid="voice-assistant-panel"
      onKeyDown={handlePanelKeyDown}
      className="fixed bottom-20 left-3 right-3 z-40 mx-auto flex max-h-[75vh] max-w-lg flex-col overflow-hidden rounded-card border border-brand-border bg-surface shadow-elevated sm:left-auto sm:right-6 sm:w-[400px]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-brand-soft/60 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-white">
            <Mic className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-bold text-ink-primary">{t('voice.panelTitle')}</h2>
            <p className="truncate text-[11px] text-ink-secondary">{t('voice.nonEmrTag')}</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <div
            role="group"
            aria-label={t('voice.languageSelector')}
            className="flex items-center gap-0.5 rounded-input border border-border-subtle bg-surface p-0.5"
          >
            {VOICE_LANG_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                aria-pressed={voiceLang === opt.code}
                title={opt.native}
                onClick={() => void handleLanguageChange(opt.code)}
                className={cn(
                  'rounded-[6px] px-1.5 py-1 text-[11px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  voiceLang === opt.code
                    ? 'bg-brand text-white'
                    : 'text-ink-secondary hover:bg-muted',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {ttsSupported && (
            <button
              type="button"
              onClick={() => {
                if (speakEnabled) stopSpeaking();
                setSpeakEnabled((prev) => !prev);
              }}
              aria-label={speakEnabled ? t('voice.muteReplies') : t('voice.unmuteReplies')}
              title={speakEnabled ? t('voice.muteReplies') : t('voice.unmuteReplies')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-input text-ink-secondary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {speakEnabled ? (
                <Volume2 className="h-4 w-4 text-brand" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              handleCancelListening();
              setOpen(false);
            }}
            aria-label={t('app.close')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-input text-ink-secondary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Conversation Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3 text-sm" aria-live="polite">
        {messages.length === 0 && (
          <div className="space-y-2 rounded-card border border-dashed border-brand-border bg-brand-soft/20 p-3 text-xs text-ink-secondary">
            <p className="font-semibold text-ink-primary">{t('voice.welcomeHeading')}</p>
            <p>{t('voice.welcomeExamples')}</p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {[
                t('voice.chipBookTomorrow'),
                t('voice.chipMyToken'),
                t('voice.chipUpcoming'),
                t('voice.chipClinicsNearMe'),
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => void resolveTurn({ text: sample }, sample)}
                  className="rounded-full border border-brand-border bg-surface px-2.5 py-1 text-[11px] font-medium text-brand hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={cn('space-y-2', m.role === 'user' ? 'text-right' : 'text-left')}>
            <div
              className={cn(
                'inline-block max-w-[92%] whitespace-pre-line rounded-card px-3 py-2 text-left text-xs leading-relaxed',
                m.role === 'user'
                  ? 'bg-brand text-white'
                  : m.error
                    ? 'border border-red-200 bg-red-50 text-[#B91C1C]'
                    : 'border border-border-subtle bg-muted text-ink-primary',
              )}
            >
              {m.text}
            </div>

            {m.response?.needsAuth && (
              <div>
                <Link
                  to={`/login?redirect=${encodeURIComponent(location.pathname)}`}
                  className="inline-flex min-h-9 items-center rounded-input bg-brand px-3 text-xs font-semibold text-white hover:bg-brand-hover"
                >
                  {t('voice.signInButton')}
                </Link>
              </div>
            )}

            {/* Queue Status Card */}
            {m.response?.queueStatus && (
              <div className="rounded-card border border-brand-border bg-brand-soft/30 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-brand">
                    {t('tracking.yourToken')}: #{m.response.queueStatus.yourToken}
                  </span>
                  <span className="rounded-full bg-surface px-2 py-0.5 font-semibold text-ink-primary">
                    {t('voice.nowServingShort', { token: m.response.queueStatus.nowServingToken })}
                  </span>
                </div>
                <p className="mt-1 text-ink-secondary">
                  {m.response.queueStatus.doctorName} · {m.response.queueStatus.clinicName}
                  {m.response.queueStatus.roomLabel ? ` · ${m.response.queueStatus.roomLabel}` : ''}
                </p>
                <p className="mt-1 font-medium text-ink-primary">
                  {t('voice.aheadAndWait', {
                    ahead: m.response.queueStatus.patientsAhead,
                    min: m.response.queueStatus.waitMin,
                    max: m.response.queueStatus.waitMax,
                  })}
                </p>
              </div>
            )}

            {/* Appointments List */}
            {m.response?.appointments && (
              <div className="space-y-2">
                {[...m.response.appointments.upcoming, ...m.response.appointments.past].map((appt) => (
                  <div
                    key={appt.id}
                    className="rounded-card border border-border-subtle bg-surface p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-ink-primary">
                        #{appt.tokenNo} · {appt.doctorName}
                      </span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase text-ink-secondary">
                        {appt.status}
                      </span>
                    </div>
                    <p className="mt-0.5 text-ink-secondary">
                      {formatClinicDate(appt.slotStart, appt.timezone, i18n.language)} ·{' '}
                      {formatClinicTime(appt.slotStart, appt.timezone, i18n.language)}
                      {appt.refCode ? ` · ${appt.refCode}` : ''}
                    </p>
                    {appt.canModify && (
                      <div className="mt-2 flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleSelectAppointmentAction(appt, 'reschedule')}
                        >
                          {t('voice.rescheduleBtn')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          onClick={() => handleSelectAppointmentAction(appt, 'cancel')}
                        >
                          {t('voice.cancelBtn')}
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Clarification Options */}
            {m.response?.clarification?.options && m.response.clarification.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {m.response.clarification.options.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isSending}
                    onClick={() =>
                      void resolveTurn(
                        { selection: opt.selection },
                        opt.label,
                      )
                    }
                    className="rounded-input border border-brand-border bg-surface px-2.5 py-1.5 text-left text-xs font-semibold text-brand hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <div>{opt.label}</div>
                    {opt.subtitle && (
                      <div className="text-[10px] font-normal text-ink-secondary">
                        {opt.subtitle}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* Slot Chips */}
            {m.response?.slots && m.response.slots.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5">
                {m.response.slots.map((slot) => (
                  <button
                    key={slot.slotStart}
                    type="button"
                    disabled={isSending}
                    onClick={() =>
                      void resolveTurn(
                        {
                          selection: {
                            clinicId: m.response?.nextContext.clinicId ?? undefined,
                            doctorId: m.response?.nextContext.doctorId ?? undefined,
                            visitDate: slot.visitDate,
                            slotStart: slot.slotStart,
                          },
                        },
                        `${formatClinicDate(slot.visitDate, slot.timezone, i18n.language)} · ${formatClinicTime(slot.slotStart, slot.timezone, i18n.language)}`,
                      )
                    }
                    className="flex flex-col items-start rounded-input border border-brand-border bg-surface px-2.5 py-1.5 text-xs hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    <span className="font-bold text-ink-primary">
                      {formatClinicTime(slot.slotStart, slot.timezone, i18n.language)}
                    </span>
                    <span className="text-[10px] text-ink-secondary">
                      #{slot.tokenNo}
                      {slot.recommended ? ` · ${t('voice.bestBadge')}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Clinics list (search_clinics without clarification) */}
            {!m.response?.clarification &&
              m.response?.clinics &&
              m.response.clinics.length > 0 && (
                <div className="space-y-1.5">
                  {m.response.clinics.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        void resolveTurn(
                          { selection: { clinicId: c.id } },
                          c.name,
                        )
                      }
                      className="block w-full rounded-input border border-border-subtle bg-surface px-2.5 py-2 text-left text-xs hover:border-brand"
                    >
                      <div className="font-bold text-ink-primary">{c.name}</div>
                      <div className="text-[11px] text-ink-secondary">{c.address}</div>
                    </button>
                  ))}
                </div>
              )}

            {/* Doctors list (search_doctors without clarification) */}
            {!m.response?.clarification &&
              m.response?.intent === 'search_doctors' &&
              m.response.doctors.length > 0 && (
                <div className="space-y-1.5">
                  {m.response.doctors.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() =>
                        void resolveTurn(
                          { text: `Book ${d.name}`, selection: { clinicId: d.clinicId, doctorId: d.id } },
                          d.name,
                        )
                      }
                      className="block w-full rounded-input border border-border-subtle bg-surface px-2.5 py-2 text-left text-xs hover:border-brand"
                    >
                      <div className="font-bold text-ink-primary">{d.name}</div>
                      <div className="text-[11px] text-ink-secondary">
                        {d.specialization} · {d.clinicName}
                      </div>
                    </button>
                  ))}
                </div>
              )}
          </div>
        ))}

        {/* Alternative Slots (on conflict or no slots on chosen date) */}
        {alternativeSlots.length > 0 && (
          <div className="space-y-1.5 rounded-card border border-amber-200 bg-amber-50 p-2.5 text-xs">
            <p className="font-semibold text-amber-900">{t('voice.alternativeSlotsTitle')}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {alternativeSlots.map((slot) => (
                <button
                  key={`${slot.visitDate}-${slot.slotStart}`}
                  type="button"
                  onClick={() =>
                    void resolveTurn(
                      {
                        selection: {
                          clinicId: pendingConfirmation?.clinic.id ?? context.clinicId ?? undefined,
                          doctorId: pendingConfirmation?.doctor.id ?? context.doctorId ?? undefined,
                          visitDate: slot.visitDate,
                          slotStart: slot.slotStart,
                        },
                      },
                      `${formatClinicDate(slot.visitDate, slot.timezone, i18n.language)} · ${formatClinicTime(slot.slotStart, slot.timezone, i18n.language)}`,
                    )
                  }
                  className="rounded-input border border-amber-300 bg-white px-2 py-1.5 text-left hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <div className="font-bold text-ink-primary">
                    {formatClinicTime(slot.slotStart, slot.timezone, i18n.language)}
                  </div>
                  <div className="text-[10px] text-ink-secondary">
                    {formatClinicDate(slot.visitDate, slot.timezone, i18n.language)} · #{slot.tokenNo}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Confirmation Card (Explicit tap required!) */}
        {pendingConfirmation && (
          <div
            data-testid="voice-confirmation-card"
            className="space-y-2.5 rounded-card border-2 border-brand bg-brand-soft/30 p-3 text-xs"
          >
            <p className="font-bold uppercase tracking-wide text-brand">
              {pendingConfirmation.action === 'book'
                ? t('voice.confirmBookTitle')
                : pendingConfirmation.action === 'cancel'
                  ? t('voice.confirmCancelTitle')
                  : t('voice.confirmRescheduleTitle')}
            </p>
            <dl className="space-y-1 text-ink-primary">
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldClinic')}</dt>
                <dd className="font-semibold">{pendingConfirmation.clinic.name}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldDoctor')}</dt>
                <dd className="font-semibold">{pendingConfirmation.doctor.name}</dd>
              </div>
              {pendingConfirmation.service && (
                <div className="flex justify-between gap-2">
                  <dt className="text-ink-secondary">{t('voice.fieldService')}</dt>
                  <dd className="font-semibold">
                    {pendingConfirmation.service.name} ({pendingConfirmation.service.durationMinutes}m)
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldDate')}</dt>
                <dd className="font-semibold">
                  {formatClinicDate(
                    pendingConfirmation.date,
                    pendingConfirmation.clinic.timezone,
                    i18n.language,
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldTime')}</dt>
                <dd className="font-semibold">
                  {formatClinicTime(
                    pendingConfirmation.slotStart,
                    pendingConfirmation.clinic.timezone,
                    i18n.language,
                  )}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldPatient')}</dt>
                <dd className="font-semibold">{pendingConfirmation.patientName}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-ink-secondary">{t('voice.fieldToken')}</dt>
                <dd className="font-bold text-brand">#{pendingConfirmation.tokenNo}</dd>
              </div>
            </dl>

            {actionError && (
              <p
                role="alert"
                className="rounded-input border border-red-200 bg-red-50 px-2.5 py-2 font-semibold text-[#B91C1C]"
              >
                {actionError}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="flex-1"
                disabled={isConfirming}
                onClick={handleCancelConfirmation}
              >
                {t('app.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={pendingConfirmation.action === 'cancel' ? 'danger' : 'primary'}
                className="flex-1"
                loading={isConfirming}
                disabled={isConfirming || !pendingConfirmation.cutoffOk}
                data-testid="voice-confirm-button"
                onClick={() => void handleExecuteConfirmation()}
              >
                {pendingConfirmation.action === 'book'
                  ? t('voice.confirmBookBtn')
                  : pendingConfirmation.action === 'cancel'
                    ? t('voice.confirmCancelBtn')
                    : t('voice.confirmRescheduleBtn')}
              </Button>
            </div>
          </div>
        )}

        {/* Confirmed Booking + QR Pass */}
        {confirmedBooking && (
          <div className="space-y-3 rounded-card border border-brand-border bg-surface p-3 text-center">
            <div className="flex items-center justify-center gap-1.5 text-sm font-bold text-brand">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>
                {t('booking.tokenLabel', { token: confirmedBooking.tokenNo })}
              </span>
            </div>
            <QrPassCard
              appointmentId={confirmedBooking.id}
              timezone={confirmedBooking.clinic.timezone}
            />
            <div className="flex gap-2">
              <Link
                to={`/live?appointmentId=${confirmedBooking.id}`}
                onClick={() => setOpen(false)}
                className="inline-flex min-h-9 flex-1 items-center justify-center gap-1 rounded-input bg-brand px-2 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('booking.trackLiveToken')}</span>
              </Link>
              <Link
                to="/appointments"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-9 flex-1 items-center justify-center gap-1 rounded-input border border-border-subtle px-2 text-xs font-semibold text-ink-primary hover:bg-muted"
              >
                <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('nav.appointments')}</span>
              </Link>
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Error Banner / Mic Status */}
      {(speechError || micState === 'listening') && (
        <div
          role={speechError ? 'alert' : 'status'}
          className={cn(
            'flex items-center justify-between gap-2 border-t px-3.5 py-2 text-xs',
            speechError
              ? 'border-red-200 bg-red-50 text-[#B91C1C]'
              : 'border-brand-border bg-brand-soft/60 text-brand',
          )}
        >
          {micState === 'listening' ? (
            <div className="flex items-center gap-2 font-semibold">
              <span className="inline-flex items-end gap-0.5" aria-hidden="true">
                <span className="h-2 w-1 animate-bounce rounded-full bg-brand" />
                <span
                  className="h-3.5 w-1 animate-bounce rounded-full bg-brand"
                  style={{ animationDelay: '120ms' }}
                />
                <span
                  className="h-2.5 w-1 animate-bounce rounded-full bg-brand"
                  style={{ animationDelay: '240ms' }}
                />
              </span>
              <span>{t('voice.listeningLabel', { lang: voiceLang })}</span>
            </div>
          ) : (
            <div className="flex items-start gap-1.5 font-medium">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{speechError ? errorMessageForSpeech(speechError) : ''}</span>
            </div>
          )}
          {micState === 'listening' && (
            <button
              type="button"
              onClick={handleCancelListening}
              className="text-[11px] font-semibold underline"
            >
              {t('app.cancel')}
            </button>
          )}
        </div>
      )}

      {/* Composer */}
      <div className="space-y-2 border-t border-border-subtle bg-surface p-3">
        <div className="flex items-end gap-2">
          <button
            type="button"
            onClick={handleMicToggle}
            aria-label={
              micState === 'listening' ? t('voice.stopMic') : t('voice.startMic')
            }
            data-testid="voice-mic-button"
            className={cn(
              'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
              micState === 'listening'
                ? 'border-red-300 bg-red-600 text-white'
                : !speechSupported
                  ? 'border-border-subtle bg-muted text-ink-tertiary'
                  : 'border-brand-border bg-brand-soft text-brand hover:bg-brand hover:text-white',
            )}
          >
            {micState === 'listening' ? (
              <Square className="h-4 w-4" aria-hidden="true" />
            ) : !speechSupported ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <textarea
            rows={1}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmitText();
              }
            }}
            placeholder={t('voice.inputPlaceholder')}
            aria-label={t('voice.transcriptLabel')}
            data-testid="voice-transcript-input"
            className="min-h-11 flex-1 resize-none overflow-x-hidden rounded-input border border-border-strong bg-surface px-3 py-2.5 text-sm leading-5 text-ink-primary placeholder:truncate placeholder:text-ink-tertiary focus:outline-none focus:ring-2 focus:ring-brand"
          />

          <Button
            type="button"
            size="sm"
            className="h-11 shrink-0 px-3"
            disabled={!transcript.trim() || isSending}
            loading={isSending}
            aria-label={t('voice.sendButton')}
            data-testid="voice-send-button"
            onClick={handleSubmitText}
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="flex items-center justify-between text-[10px] text-ink-tertiary">
          <span>{t('voice.privacyFooter')}</span>
          {consentGranted && (
            <button
              type="button"
              onClick={handleRevokeConsent}
              className="font-semibold text-brand hover:underline"
            >
              {t('voice.revokeConsent')}
            </button>
          )}
        </div>
      </div>

      <VoiceConsentDialog
        open={consentDialogOpen}
        onAccept={() => {
          writeVoiceConsent(true);
          setConsentGranted(true);
          setConsentDialogOpen(false);
          beginListening();
        }}
        onDecline={() => {
          setConsentDialogOpen(false);
          showToast(t('voice.consentDeclinedHint'), 'info');
        }}
      />
    </section>
  );
}
