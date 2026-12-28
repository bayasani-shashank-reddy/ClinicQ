import { describe, expect, it } from 'vitest';
import { APPOINTMENT_STATUSES, canTransition } from '@clinicq/shared';

describe('canTransition state machine', () => {
  it('allows valid clinical transitions including booked/checked_in -> no_show', () => {
    expect(canTransition('booked', 'checked_in')).toBe(true);
    expect(canTransition('booked', 'cancelled')).toBe(true);
    expect(canTransition('booked', 'no_show')).toBe(true);
    expect(canTransition('checked_in', 'in_consultation')).toBe(true);
    expect(canTransition('checked_in', 'no_show')).toBe(true);
    expect(canTransition('in_consultation', 'completed')).toBe(true);
  });

  it('rejects illegal transitions including in_consultation -> no_show and terminal states', () => {
    expect(canTransition('in_consultation', 'no_show')).toBe(false);
    expect(canTransition('in_consultation', 'cancelled')).toBe(false);
    expect(canTransition('booked', 'in_consultation')).toBe(false);
    expect(canTransition('booked', 'completed')).toBe(false);
    expect(canTransition('checked_in', 'cancelled')).toBe(false);

    for (const terminal of ['completed', 'cancelled', 'no_show'] as const) {
      for (const next of APPOINTMENT_STATUSES) {
        expect(canTransition(terminal, next)).toBe(false);
      }
    }
  });
});
