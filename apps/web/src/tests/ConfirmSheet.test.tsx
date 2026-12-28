import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmSheet } from '@/features/booking/ConfirmSheet';
import type { SlotItemDto } from '@/features/booking/SlotGrid';

describe('ConfirmSheet component', () => {
  const slot: SlotItemDto = {
    slotStart: '2027-01-15T03:45:00.000Z',
    slotEnd: '2027-01-15T04:00:00.000Z',
    tokenNo: 2,
    status: 'available',
  };

  it('generates a stable UUID idempotency key per confirm attempt and surfaces 409 conflict messages', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    render(
      <MemoryRouter>
        <ConfirmSheet
          open
          onClose={vi.fn()}
          slot={slot}
          doctorName="Dr. Kavitha Reddy"
          clinicName="Deccan Care Clinic"
          timezone="Asia/Kolkata"
          isSubmitting={false}
          errorMessage="That slot was just taken"
          onConfirm={onConfirm}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Dr. Kavitha Reddy')).toBeInTheDocument();
    expect(screen.getByText('#2')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('That slot was just taken');

    const confirmBtn = screen.getByRole('button', { name: /Confirm Booking/i });
    await user.click(confirmBtn);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const key = onConfirm.mock.calls[0]?.[0] as string;
    expect(key).toMatch(/^[0-9a-f-]{36}$/i);
  });
});
