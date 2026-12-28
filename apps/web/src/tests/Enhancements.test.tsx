import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QrPassCard } from '@/components/common/QrPassCard';
import { ToastProvider } from '@/components/ui/toast';
import { AnalyticsPage } from '@/features/admin/AnalyticsPage';
import { ClinicSettingsPage } from '@/features/admin/ClinicSettingsPage';
import { SystemHealthPage } from '@/features/admin/SystemHealthPage';
import { AuthProvider } from '@/features/auth/useAuth';
import { QrCheckInDialog } from '@/features/dashboard/QrCheckInDialog';
import { NotificationCentrePage } from '@/features/notifications/NotificationCentrePage';
import type * as ApiModule from '@/lib/api';

const apiFetchMock = vi.fn<(path: string, opts?: { method?: string }) => Promise<unknown>>();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    refreshSession: vi.fn().mockResolvedValue({
      accessToken: 'test-token',
      user: {
        id: 'u1',
        role: 'admin',
        name: 'Test Admin',
        phone: '+919999999999',
        email: 'admin@clinicq.test',
        clinicId: 'c1',
      },
    }),
    apiFetch: (path: string, opts?: { method?: string }) => apiFetchMock(path, opts),
  };
});

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('ClinicQ Phase 2/3 UI Components', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it('renders QrPassCard with deterministic QR SVG matrix, reference code, and token number', async () => {
    apiFetchMock.mockResolvedValueOnce({
      appointmentId: 'a1',
      refCode: 'CQ-847210',
      qrToken: 'signed-qr-payload-token',
      tokenNo: 7,
      status: 'booked',
      slotStart: '2027-01-15T04:00:00.000Z',
      clinicName: 'Deccan Care Clinic',
      doctorName: 'Dr. Kavitha Reddy',
      patientName: 'Sita Devi',
    });

    renderWithProviders(<QrPassCard appointmentId="a1" timezone="Asia/Kolkata" />);

    const refs = await screen.findAllByText('CQ-847210');
    expect(refs.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(screen.getByText(/#7/)).toBeInTheDocument();
  });

  it('renders NotificationCentrePage and saves patient notification preferences', async () => {
    const user = userEvent.setup();
    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === '/auth/me' && opts?.method === 'PATCH') {
        return Promise.resolve({ user: { name: 'Ramesh' } });
      }
      if (path === '/auth/me') {
        return Promise.resolve({
          user: {
            id: 'p1',
            name: 'Ramesh Rao',
            phone: '+919876500001',
            optedOut: false,
            preferredLocale: 'en',
            quietHoursStart: '22:00',
            quietHoursEnd: '07:00',
          },
        });
      }
      if (path === '/notifications/mine') {
        return Promise.resolve({
          notifications: [
            {
              id: 'n1',
              appointmentId: 'a1',
              type: 'confirmation',
              channel: 'whatsapp',
              locale: 'en',
              status: 'delivered',
              scheduledFor: '2027-01-15T03:00:00.000Z',
              sentAt: '2027-01-15T03:00:02.000Z',
              error: null,
              createdAt: '2027-01-15T03:00:00.000Z',
              appointment: {
                tokenNo: 4,
                slotStart: '2027-01-15T04:00:00.000Z',
                clinic: { name: 'Deccan Care', timezone: 'Asia/Kolkata' },
                doctor: { user: { name: 'Dr. Anand' } },
              },
            },
          ],
        });
      }
      if (path === '/auth/sessions') {
        return Promise.resolve({
          sessions: [
            {
              id: 's1',
              userAgent: 'Chrome Mobile',
              ipAddress: '127.0.0.1',
              createdAt: '2027-01-15T03:00:00.000Z',
              expiresAt: '2027-01-22T03:00:00.000Z',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    renderWithProviders(<NotificationCentrePage />);

    expect(await screen.findByDisplayValue('Ramesh Rao')).toBeInTheDocument();
    expect(screen.getByText(/confirmation · #4/i)).toBeInTheDocument();
    expect(screen.getByText('Chrome Mobile')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save Preferences/i }));
    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        '/auth/me',
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });

  it('renders AnalyticsPage KPIs, wait accuracy MAE, and doctor utilization', async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path.startsWith('/clinics')) return Promise.resolve({ clinics: [] });
      if (path.startsWith('/analytics/clinic')) {
        return Promise.resolve({
          clinicId: 'c1',
          clinicName: 'Deccan Care Clinic',
          windowDays: 30,
          summary: {
            totalBookings: 42,
            completedCount: 38,
            checkedInCount: 40,
            noShowCount: 2,
            cancelledCount: 2,
            walkInCount: 5,
            noShowRatePercent: 4.8,
            avgActualWaitMinutes: 12.5,
            avgFeedbackRating: 4.7,
            feedbackCount: 15,
          },
          funnel: { booked: 42, checkedIn: 40, completed: 38, cancelled: 2, noShow: 2 },
          waitAccuracy: { sampleCount: 30, maeMinutes: 2.3, intervalCoveragePercent: 90 },
          peakHours: [{ hour: 10, count: 14 }],
          doctorUtilization: [
            {
              doctorId: 'd1',
              doctorName: 'Dr. Kavitha Reddy',
              specialization: 'General Medicine',
              totalAppointments: 42,
              completedCount: 38,
              noShowCount: 2,
              avgConsultMinutes: 11,
              totalConsultMinutes: 418,
            },
          ],
        });
      }
      if (path.startsWith('/feedback/clinic')) {
        return Promise.resolve({ feedback: [] });
      }
      return Promise.resolve({});
    });

    renderWithProviders(<AnalyticsPage />);

    expect(await screen.findByText('4.8%')).toBeInTheDocument();
    expect(screen.getByText('12.5m')).toBeInTheDocument();
    expect(screen.getByText('Dr. Kavitha Reddy')).toBeInTheDocument();
  });

  it('renders SystemHealthPage infrastructure health, audit chain status, and services list', async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path.startsWith('/clinics')) return Promise.resolve({ clinics: [] });
      if (path === '/admin/system-health') {
        return Promise.resolve({
          timestamp: '2027-01-15T05:00:00.000Z',
          postgres: { status: 'ok', latencyMs: 4 },
          redis: { status: 'ok' },
          outbox: { pendingCount: 0, dlqCount: 0 },
          sessions: { activeStaffSessions: 2 },
          circuitBreakers: { whatsapp: 'closed', sms: 'closed' },
          auditChain: { valid: true, checkedCount: 12 },
        });
      }
      if (path === '/notifications/dlq') return Promise.resolve({ dlq: [] });
      if (path === '/services') {
        return Promise.resolve({
          services: [
            {
              id: 'svc-1',
              name: 'General Consultation',
              description: null,
              durationMinutes: 15,
              bufferMinutes: 0,
              isActive: true,
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    renderWithProviders(<SystemHealthPage />);

    expect(await screen.findByText(/12 entries verified/i)).toBeInTheDocument();
    expect(screen.getByText('General Consultation')).toBeInTheDocument();
  });

  it('renders QrPassCard real QR download + error retry recovery', async () => {
    const user = userEvent.setup();
    apiFetchMock.mockRejectedValueOnce(new Error('Network down'));

    renderWithProviders(<QrPassCard appointmentId="a-retry" timezone="Asia/Kolkata" />);

    expect(await screen.findByText(/Could not load QR pass/i)).toBeInTheDocument();

    apiFetchMock.mockResolvedValueOnce({
      appointmentId: 'a-retry',
      refCode: 'CQ-RETRY99',
      qrToken: 'v2.id.CQ-RETRY99.9999999999.abcdef',
      expiresAt: '2027-01-15T10:00:00.000Z',
      tokenNo: 9,
      status: 'booked',
      slotStart: '2027-01-15T04:00:00.000Z',
      clinicName: 'Deccan Care Clinic',
      doctorName: 'Dr. Kavitha Reddy',
      patientName: 'Sita Devi',
    });

    await user.click(screen.getByRole('button', { name: /Try again/i }));
    await waitFor(() => expect(screen.getAllByText('CQ-RETRY99').length).toBeGreaterThanOrEqual(1));
    expect(await screen.findByRole('button', { name: /Download QR/i })).toBeInTheDocument();
  });

  it('supports QrCheckInDialog reference lookup and check-in submission', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    apiFetchMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path.startsWith('/appointments/lookup')) {
        return Promise.resolve({
          appointment: {
            id: 'a-qr-1',
            tokenNo: 14,
            refCode: 'CQ-112233',
            status: 'booked',
            slotStart: '2027-01-15T04:30:00.000Z',
            patient: { name: 'Meena Kumari', phone: '+919876543210' },
            doctor: { user: { name: 'Dr. Kavitha Reddy' } },
            clinic: { timezone: 'Asia/Kolkata' },
          },
        });
      }
      if (path === '/queue/check-in-by-code' && opts?.method === 'POST') {
        return Promise.resolve({ appointment: { tokenNo: 14 } });
      }
      return Promise.resolve({});
    });

    renderWithProviders(<QrCheckInDialog open onClose={onClose} doctorId="doc-1" />);

    const input = screen.getByPlaceholderText('CQ-XXXXXX or v2....');
    await user.type(input, 'CQ-112233');
    await user.click(screen.getByRole('button', { name: /Lookup appointment/i }));

    expect(await screen.findByText(/Meena Kumari/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Check In/i }));

    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith('/queue/check-in-by-code', {
        method: 'POST',
        body: { code: 'CQ-112233' },
      }),
    );
  });

  it('renders ClinicSettingsPage clinic profile and staff roster', async () => {
    apiFetchMock.mockImplementation((path: string) => {
      if (path.startsWith('/clinics/me')) {
        return Promise.resolve({
          clinic: {
            id: 'c1',
            name: 'Deccan Care Clinic',
            address: 'Banjara Hills',
            phone: '+914023351234',
            timezone: 'Asia/Kolkata',
            slug: 'deccan-care',
            description: 'Multi-speciality care',
            settings: {
              autoNoShowMinutes: 30,
              defaultGraceMinutes: 15,
              defaultFairnessPolicy: 'scheduled_first',
            },
          },
        });
      }
      if (path.startsWith('/staff')) {
        return Promise.resolve({
          staff: [
            {
              id: 's1',
              name: 'Lakshmi Devi',
              email: 'reception@deccancare.in',
              phone: '+919000000002',
              role: 'receptionist',
              isActive: true,
            },
          ],
        });
      }
      if (path.startsWith('/clinics')) return Promise.resolve({ clinics: [] });
      return Promise.resolve({});
    });

    renderWithProviders(<ClinicSettingsPage />);

    expect(await screen.findByDisplayValue('Deccan Care Clinic')).toBeInTheDocument();
    expect(await screen.findByText('Lakshmi Devi')).toBeInTheDocument();
  });
});
