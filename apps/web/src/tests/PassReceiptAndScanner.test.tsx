import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/toast';
import { AuthProvider } from '@/features/auth/useAuth';
import { QrCheckInDialog } from '@/features/dashboard/QrCheckInDialog';
import { PassReceiptPage } from '@/features/receipt/PassReceiptPage';
import { ApiError } from '@/lib/api';
import type * as ApiModule from '@/lib/api';

const apiFetchMock = vi.fn<(path: string, opts?: { method?: string; body?: unknown }) => Promise<unknown>>();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return {
    ...actual,
    refreshSession: vi.fn().mockResolvedValue(null),
    apiFetch: (path: string, opts?: { method?: string; body?: unknown }) => apiFetchMock(path, opts),
  };
});

function setHash(hash: string) {
  window.history.replaceState(null, '', hash ? `/pass${hash}` : '/pass');
}

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

const sampleReceipt = {
  refCode: 'CQ-DEMO01',
  tokenNo: 4,
  status: 'booked' as const,
  visitDate: '2026-12-29',
  slotStart: '2026-12-29T04:30:00.000Z',
  slotEnd: '2026-12-29T04:45:00.000Z',
  expiresAt: '2026-12-29T09:00:00.000Z',
  clinic: {
    name: 'Deccan Care Clinic',
    address: 'Road No. 12, Banjara Hills',
    phone: '+914023351234',
    timezone: 'Asia/Kolkata',
  },
  doctor: { name: 'Dr. Kavitha Reddy', specialization: 'General Physician', roomLabel: 'Room 101' },
  service: { name: 'General OPD Consultation', durationMinutes: 15 },
  patient: { maskedName: 'A*** K***', maskedPhone: '+91 ••••••3201' },
};

describe('PassReceiptPage & Staff QR Scanner', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    setHash('');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders public receipt with masked patient info, print button, and cancelled banner', async () => {
    setHash('#v2.id.CQ-DEMO01.9999999999.sig');
    apiFetchMock.mockResolvedValueOnce({ receipt: { ...sampleReceipt, status: 'cancelled' } });

    renderWithProviders(<PassReceiptPage />);

    expect(await screen.findByText('CQ-DEMO01')).toBeInTheDocument();
    expect(screen.getByText('#4')).toBeInTheDocument();
    expect(screen.getByText('A*** K***')).toBeInTheDocument();
    expect(screen.getByText('+91 ••••••3201')).toBeInTheDocument();
    expect(screen.getByText(/appointment has been cancelled/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Print \/ Save as PDF/i })).toBeInTheDocument();
  });

  it('renders completed status banner on receipt', async () => {
    setHash('#v2.id.CQ-DEMO01.9999999999.sig');
    apiFetchMock.mockResolvedValueOnce({ receipt: { ...sampleReceipt, status: 'completed' } });

    renderWithProviders(<PassReceiptPage />);

    expect(await screen.findByText('CQ-DEMO01')).toBeInTheDocument();
    expect(screen.getByText(/consultation has been completed/i)).toBeInTheDocument();
  });

  it('shows clear message when pass token is missing from URL hash', async () => {
    renderWithProviders(<PassReceiptPage />);
    expect(await screen.findByText(/No Pass Token Found/i)).toBeInTheDocument();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('shows clear message for expired QR pass token', async () => {
    setHash('#v2.expired');
    apiFetchMock.mockRejectedValueOnce(new ApiError(410, 'QR_EXPIRED', 'This pass has expired.'));
    renderWithProviders(<PassReceiptPage />);
    expect(await screen.findByRole('heading', { name: /QR Pass Expired/i })).toBeInTheDocument();
    expect(screen.getByText(/This pass has expired\./i)).toBeInTheDocument();
  });

  it('shows clear message for tampered or invalid QR pass token', async () => {
    setHash('#v2.tampered');
    apiFetchMock.mockRejectedValueOnce(new ApiError(401, 'INVALID_QR_TOKEN', 'Signature invalid'));
    renderWithProviders(<PassReceiptPage />);
    expect(await screen.findByText(/Invalid or Tampered Pass/i)).toBeInTheDocument();
    expect(screen.getByText(/Signature invalid/i)).toBeInTheDocument();
  });

  it('handles no camera available error cleanly', async () => {
    const user = userEvent.setup();
    const notFoundErr = Object.assign(new Error('no device'), { name: 'NotFoundError' });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(notFoundErr) },
    });

    renderWithProviders(<QrCheckInDialog open onClose={vi.fn()} doctorId="d1" canCheckIn />);
    await user.click(screen.getByRole('button', { name: /Scan with Camera/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no camera/i);
  });

  it('handles camera permission denied and doctor read-only inspect mode', async () => {
    const user = userEvent.setup();
    const deniedErr = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(deniedErr) },
    });

    apiFetchMock.mockResolvedValueOnce({
      appointment: {
        id: 'a-doc-1',
        tokenNo: 8,
        refCode: 'CQ-DOC888',
        status: 'booked',
        slotStart: '2026-12-29T04:30:00.000Z',
        patient: { name: 'Divya Nair', phone: '+919876543202' },
        doctor: { user: { name: 'Dr. Kavitha Reddy' }, roomLabel: 'Room 101' },
        clinic: { timezone: 'Asia/Kolkata' },
        service: { name: 'General OPD Consultation', durationMinutes: 15 },
        canCheckIn: false,
      },
    });

    renderWithProviders(<QrCheckInDialog open onClose={vi.fn()} doctorId="d1" canCheckIn={false} />);

    // Camera denied message
    await user.click(screen.getByRole('button', { name: /Scan with Camera/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission was denied/i);

    // Doctor mode shows Inspect Pass (NOT Check In)
    expect(screen.getByRole('button', { name: /Inspect Pass/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Check In$/i })).toBeNull();

    await user.type(screen.getByPlaceholderText('CQ-XXXXXX or v2....'), 'https://demo.app/pass#v2.tok');
    await user.click(screen.getByRole('button', { name: /Inspect Pass/i }));
    expect(await screen.findByText(/Divya Nair/)).toBeInTheDocument();
  });
});
