import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { AuthProvider } from '@/features/auth/useAuth';
import { mapSpeechError, sanitizeForSpeech } from '@/features/voice/speech';
import { VoiceAssistantPanel } from '@/features/voice/VoiceAssistantPanel';
import { VOICE_CONSENT_STORAGE_KEY } from '@/features/voice/VoiceConsentDialog';
import { ApiError } from '@/lib/api';
import type * as ApiModule from '@/lib/api';
import i18n from '@/lib/i18n';

const apiFetchMock =
  vi.fn<(path: string, opts?: { method?: string; headers?: Record<string, string>; body?: unknown }) => Promise<unknown>>();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    refreshSession: vi.fn().mockResolvedValue({
      accessToken: 'patient-token',
      user: {
        id: 'p-1',
        role: 'patient',
        name: 'Aarav Kumar',
        phone: '+919876543201',
        email: null,
        clinicId: null,
      },
    }),
    apiFetch: (
      path: string,
      opts?: { method?: string; headers?: Record<string, string>; body?: unknown },
    ) => apiFetchMock(path, opts),
  };
});

function renderAssistant() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/book']}>
            <VoiceAssistantPanel />
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const sampleConfirmCard = {
  action: 'book' as const,
  idempotencyKey: '11111111-1111-4111-8111-111111111111',
  clinic: { id: 'c-1', name: 'Deccan Care Clinic', timezone: 'Asia/Kolkata' },
  doctor: { id: 'd-1', name: 'Dr. Kavitha Reddy', specialization: 'General Physician', roomLabel: 'Room 101' },
  service: { id: 's-1', name: 'General OPD Consultation', durationMinutes: 15 },
  date: '2026-12-29',
  slotStart: '2026-12-29T04:30:00.000Z',
  slotEnd: '2026-12-29T04:45:00.000Z',
  tokenNo: 5,
  patientName: 'Aarav Kumar',
  cutoffOk: true,
};

function resolveWithConfirmation(card = sampleConfirmCard) {
  return {
    intent: 'book',
    language: 'en-IN',
    reply: 'Ready to book. Please confirm.',
    spokenReply: 'Ready to book. Please confirm.',
    needsAuth: false,
    needsClarification: false,
    needsMedicalDisclaimer: false,
    clarification: null,
    clinics: [],
    doctors: [],
    services: [],
    slots: [],
    alternativeSlots: [],
    appointments: null,
    queueStatus: null,
    confirmation: card,
    nextContext: { clinicId: 'c-1', doctorId: 'd-1', visitDate: '2026-12-29', pendingAction: 'book' },
  };
}

describe('ClinicQ Voice Assistant UI & Speech Helpers', () => {
  beforeEach(async () => {
    apiFetchMock.mockReset();
    window.localStorage.clear();
    await i18n.changeLanguage('en');
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it('maps Web Speech API errors and redacts OTPs/secrets from spoken text', () => {
    expect(mapSpeechError('not-allowed')).toBe('permission_denied');
    expect(mapSpeechError('service-not-allowed')).toBe('permission_denied');
    expect(mapSpeechError('no-speech')).toBe('no_speech');
    expect(mapSpeechError('network')).toBe('network');
    expect(mapSpeechError('audio-capture')).toBe('audio_capture');
    expect(sanitizeForSpeech('Your OTP is 482910 and v2.abc123456789012345')).not.toContain('482910');
    expect(sanitizeForSpeech('Your OTP is 482910 and v2.abc123456789012345')).toContain('your QR pass');
  });

  it('handles unsupported browser gracefully and supports typed fallback', async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValueOnce(resolveWithConfirmation());
    renderAssistant();

    await user.click(screen.getByTestId('voice-assistant-trigger'));
    await user.click(screen.getByTestId('voice-mic-button'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not supported/i);

    await user.type(screen.getByTestId('voice-transcript-input'), 'Book Dr. Kavitha Reddy tomorrow 10 am');
    await user.click(screen.getByTestId('voice-send-button'));

    expect(await screen.findByTestId('voice-confirmation-card')).toBeInTheDocument();
    expect(screen.getByText('Deccan Care Clinic')).toBeInTheDocument();
    expect(screen.getByText('Dr. Kavitha Reddy')).toBeInTheDocument();
    expect(screen.getByText('Aarav Kumar')).toBeInTheDocument();
  });

  it('shows privacy consent before first mic use and handles mocked permission_denied / network errors', async () => {
    const user = userEvent.setup();
    const errBox: { emit: ((ev: { error: string }) => void) | null } = { emit: null };
    class FakeSpeechRecognition {
      lang = 'en-IN';
      continuous = false;
      interimResults = true;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      start() {
        this.onstart?.();
        errBox.emit = (ev) => this.onerror?.(ev);
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = FakeSpeechRecognition;

    renderAssistant();
    await user.click(screen.getByTestId('voice-assistant-trigger'));
    await user.click(screen.getByTestId('voice-mic-button'));

    expect(await screen.findByText(/Voice Microphone Consent/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Allow & Start Mic/i }));
    expect(window.localStorage.getItem(VOICE_CONSENT_STORAGE_KEY)).toBe('granted');

    // Simulate permission_denied
    errBox.emit?.({ error: 'not-allowed' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission was denied/i);

    // Simulate network error on retry
    await user.click(screen.getByTestId('voice-mic-button'));
    errBox.emit?.({ error: 'network' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/network error/i);

    // Simulate no_speech error
    await user.click(screen.getByTestId('voice-mic-button'));
    errBox.emit?.({ error: 'no-speech' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/No speech detected/i);
  });

  it('switches language selector across EN, TE, and HI and persists preference via PATCH /auth/me/preferences', async () => {
    const user = userEvent.setup();
    apiFetchMock.mockResolvedValue({});
    renderAssistant();

    await user.click(screen.getByTestId('voice-assistant-trigger'));
    await user.click(screen.getByRole('button', { name: 'తె' }));
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith('/auth/me/preferences', {
        method: 'PATCH',
        body: { preferredLocale: 'te' },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'हि' }));
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith('/auth/me/preferences', {
        method: 'PATCH',
        body: { preferredLocale: 'hi' },
      }),
    );
  });

  it('books only once on double-confirm with idempotency key and renders QR pass', async () => {
    const user = userEvent.setup();
    let resolveBook!: (val: unknown) => void;
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === '/voice/resolve') return Promise.resolve(resolveWithConfirmation());
      if (path === '/slots/hold') return Promise.resolve({ held: true });
      if (path === '/appointments' && opts?.method === 'POST') {
        return new Promise((resolve) => {
          resolveBook = resolve;
        });
      }
      if (path === '/appointments/appt-99/pass') {
        return Promise.resolve({
          appointmentId: 'appt-99',
          refCode: 'CQ-VOICE99',
          qrToken: 'v2.appt-99.CQ-VOICE99.9999999999.sig',
          tokenNo: 5,
          status: 'booked',
          slotStart: '2026-12-29T04:30:00.000Z',
          clinicName: 'Deccan Care Clinic',
          doctorName: 'Dr. Kavitha Reddy',
          patientName: 'Aarav Kumar',
        });
      }
      return Promise.resolve({});
    });

    renderAssistant();
    await user.click(screen.getByTestId('voice-assistant-trigger'));
    await user.type(screen.getByTestId('voice-transcript-input'), 'Book tomorrow 10 AM');
    await user.click(screen.getByTestId('voice-send-button'));

    const confirmBtn = await screen.findByTestId('voice-confirm-button');
    // Double-tap immediately
    await user.dblClick(confirmBtn);

    const postCalls = apiFetchMock.mock.calls.filter(
      ([path, opts]) => path === '/appointments' && opts?.method === 'POST',
    );
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0]?.[1]?.headers).toEqual({
      'Idempotency-Key': '11111111-1111-4111-8111-111111111111',
    });

    resolveBook({
      appointment: {
        id: 'appt-99',
        doctorId: 'd-1',
        refCode: 'CQ-VOICE99',
        slotStart: '2026-12-29T04:30:00.000Z',
        slotEnd: '2026-12-29T04:45:00.000Z',
        tokenNo: 5,
        status: 'booked',
        doctor: { user: { name: 'Dr. Kavitha Reddy' } },
        clinic: { id: 'c-1', name: 'Deccan Care Clinic', timezone: 'Asia/Kolkata', slug: 'deccan-care' },
      },
    });

    expect((await screen.findAllByText('CQ-VOICE99')).length).toBeGreaterThanOrEqual(1);
  });

  it('cancels before confirming without booking and shows alternative slots on 409 conflict', async () => {
    const user = userEvent.setup();
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === '/voice/resolve') return Promise.resolve(resolveWithConfirmation());
      if (path === '/slots/hold') return Promise.resolve({ held: true });
      if (path === '/appointments' && opts?.method === 'POST') {
        return Promise.reject(new ApiError(409, 'SLOT_TAKEN', 'That slot was just taken'));
      }
      if (path.startsWith('/doctors/d-1/slots')) {
        return Promise.resolve({
          timezone: 'Asia/Kolkata',
          slots: [
            {
              slotStart: '2026-12-29T05:00:00.000Z',
              slotEnd: '2026-12-29T05:15:00.000Z',
              tokenNo: 7,
              status: 'available',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    renderAssistant();
    await user.click(screen.getByTestId('voice-assistant-trigger'));
    await user.type(screen.getByTestId('voice-transcript-input'), 'Book Dr. Kavitha 10 AM');
    await user.click(screen.getByTestId('voice-send-button'));

    await screen.findByTestId('voice-confirmation-card');
    await user.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(apiFetchMock).toHaveBeenCalledWith('/slots/hold', expect.objectContaining({ method: 'DELETE' }));
    expect(
      apiFetchMock.mock.calls.filter(([p, o]) => p === '/appointments' && o?.method === 'POST'),
    ).toHaveLength(0);

    // Now test conflict -> alternative slots
    await user.type(screen.getByTestId('voice-transcript-input'), 'Book Dr. Kavitha 10 AM');
    await user.click(screen.getByTestId('voice-send-button'));
    await user.click(await screen.findByTestId('voice-confirm-button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That slot was just taken');
    expect(await screen.findByText(/Alternative available slots/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/#7/)).toBeInTheDocument());
  });
});
