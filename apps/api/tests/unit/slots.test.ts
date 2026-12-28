import { describe, expect, it } from 'vitest';
import { sliceRangesIntoSlots } from '../../src/modules/slots/service.js';
import { zonedWallTimeToUtc } from '../../src/utils/timezone.js';

describe('slot generation pure logic', () => {
  it('handles two ranges with a lunch break and assigns sequential token numbers', () => {
    const slots = sliceRangesIntoSlots('2027-01-15', 'Asia/Kolkata', 15, [
      { startTime: '09:00', endTime: '13:00' },
      { startTime: '14:00', endTime: '18:00' },
    ]);

    // 4 hours morning (16 slots) + 4 hours afternoon (16 slots) = 32 slots
    expect(slots).toHaveLength(32);
    expect(slots[0]!.tokenNo).toBe(1);
    expect(slots[0]!.slotStart.toISOString()).toBe('2027-01-15T03:30:00.000Z'); // 09:00 IST
    expect(slots[15]!.tokenNo).toBe(16);
    expect(slots[15]!.slotEnd.toISOString()).toBe('2027-01-15T07:30:00.000Z'); // 13:00 IST

    // Lunch break 13:00-14:00 IST (07:30Z-08:30Z) must have zero slots
    const lunchSlots = slots.filter(
      (s) =>
        s.slotStart.getTime() >= Date.parse('2027-01-15T07:30:00.000Z') &&
        s.slotStart.getTime() < Date.parse('2027-01-15T08:30:00.000Z'),
    );
    expect(lunchSlots).toHaveLength(0);

    // Afternoon resumes at token 17 (14:00 IST = 08:30Z)
    expect(slots[16]!.tokenNo).toBe(17);
    expect(slots[16]!.slotStart.toISOString()).toBe('2027-01-15T08:30:00.000Z');
  });

  it('produces zero slots on a leave day (empty ranges)', () => {
    const slots = sliceRangesIntoSlots('2027-01-16', 'Asia/Kolkata', 15, []);
    expect(slots).toHaveLength(0);
  });

  it('correctly filters past slots for today while keeping future slots', () => {
    const slots = sliceRangesIntoSlots('2027-01-15', 'Asia/Kolkata', 30, [
      { startTime: '09:00', endTime: '12:00' },
    ]);
    const nowMidMorning = zonedWallTimeToUtc('2027-01-15', '10:15', 'Asia/Kolkata');
    const remaining = slots.filter((s) => s.slotStart.getTime() > nowMidMorning.getTime());

    // 09:00, 09:30, 10:00 are <= 10:15 so filtered out; 10:30, 11:00, 11:30 remain
    expect(remaining.map((s) => s.tokenNo)).toEqual([4, 5, 6]);
  });

  it('generates accurate UTC timestamps for dates far in the future', () => {
    const slots = sliceRangesIntoSlots('2032-08-20', 'Asia/Kolkata', 20, [
      { startTime: '10:00', endTime: '11:00' },
    ]);
    expect(slots).toHaveLength(3);
    expect(slots[0]!.slotStart.toISOString()).toBe('2032-08-20T04:30:00.000Z');
    expect(slots[2]!.slotEnd.toISOString()).toBe('2032-08-20T05:30:00.000Z');
  });
});
