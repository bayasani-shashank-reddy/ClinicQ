import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SlotGrid, type SlotItemDto } from '@/features/booking/SlotGrid';

describe('SlotGrid component', () => {
  const slots: SlotItemDto[] = [
    {
      slotStart: '2027-01-15T03:30:00.000Z',
      slotEnd: '2027-01-15T03:45:00.000Z',
      tokenNo: 1,
      status: 'booked',
    },
    {
      slotStart: '2027-01-15T03:45:00.000Z',
      slotEnd: '2027-01-15T04:00:00.000Z',
      tokenNo: 2,
      status: 'available',
      recommended: true,
      recommendationReason: 'Next earliest opening',
    },
    {
      slotStart: '2027-01-15T04:00:00.000Z',
      slotEnd: '2027-01-15T04:15:00.000Z',
      tokenNo: 3,
      status: 'held',
    },
  ];

  it('disables booked and held slots and calls onSelectSlot for available slots', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <SlotGrid
        slots={slots}
        timezone="Asia/Kolkata"
        selectedSlotStart={null}
        onSelectSlot={onSelect}
      />,
    );

    const buttons = screen.getAllByRole('button');
    expect(buttons[0]).toBeDisabled();
    expect(buttons[1]).toBeEnabled();
    expect(buttons[2]).toBeDisabled();
    expect(screen.getByText('Best')).toBeInTheDocument();

    await user.click(buttons[1]!);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(slots[1]);
  });

  it('renders friendly empty message when no slots are scheduled', () => {
    render(
      <SlotGrid
        slots={[]}
        timezone="Asia/Kolkata"
        selectedSlotStart={null}
        onSelectSlot={vi.fn()}
      />,
    );

    expect(screen.getByText(/No slots scheduled/i)).toBeInTheDocument();
  });
});
