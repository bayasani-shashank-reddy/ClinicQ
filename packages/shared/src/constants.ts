export const ROLES = ['patient', 'doctor', 'receptionist', 'admin', 'system_admin'] as const;
export type Role = (typeof ROLES)[number];

export const STAFF_PERMISSIONS = [
  'canOverrideQueue',
  'canExportAnalytics',
  'canManageServices',
  'canReassignDoctors',
  'canManageStaff',
] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];

export const DEFAULT_STAFF_PERMISSIONS: Record<Role, Partial<Record<StaffPermission, boolean>>> = {
  patient: {},
  doctor: {
    canOverrideQueue: true,
    canExportAnalytics: false,
    canManageServices: false,
    canReassignDoctors: false,
    canManageStaff: false,
  },
  receptionist: {
    canOverrideQueue: true,
    canExportAnalytics: false,
    canManageServices: false,
    canReassignDoctors: false,
    canManageStaff: false,
  },
  admin: {
    canOverrideQueue: true,
    canExportAnalytics: true,
    canManageServices: true,
    canReassignDoctors: true,
    canManageStaff: true,
  },
  system_admin: {
    canOverrideQueue: true,
    canExportAnalytics: true,
    canManageServices: true,
    canReassignDoctors: true,
    canManageStaff: true,
  },
};

export const APPOINTMENT_STATUSES = [
  'booked',
  'checked_in',
  'in_consultation',
  'completed',
  'cancelled',
  'no_show',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const APPOINTMENT_SOURCES = ['online', 'walk_in'] as const;
export type AppointmentSource = (typeof APPOINTMENT_SOURCES)[number];

export const QUEUE_STATUSES = ['open', 'paused', 'closed'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export const EXCEPTION_KINDS = ['off', 'custom_hours'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

export const NOTIFICATION_TYPES = [
  'confirmation',
  'reminder_24h',
  'reminder_2h',
  'turn_near',
  'delay_notice',
  'waitlist_offer',
  'cancellation',
  'reschedule',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['whatsapp', 'sms'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_STATUSES = [
  'pending',
  'sending',
  'sent',
  'delivered',
  'failed',
  'retry_scheduled',
  'skipped',
] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const WAITLIST_STATUSES = [
  'waiting',
  'offered',
  'accepted',
  'expired',
  'cancelled',
] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

export const OUTBOX_STATUSES = ['pending', 'enqueued', 'sent', 'dlq', 'skipped'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const FAIRNESS_POLICIES = [
  'scheduled_first',
  'arrival_order',
  'interleave_walkins',
] as const;
export type FairnessPolicy = (typeof FAIRNESS_POLICIES)[number];

export const QUEUE_REASON_CODES = [
  'patient_request',
  'late_arrival',
  'grace_expired',
  'doctor_break',
  'doctor_unavailable',
  'priority_override',
  'auto_no_show',
  'walk_in_overflow',
] as const;
export type QueueReasonCode = (typeof QUEUE_REASON_CODES)[number];

const ALLOWED_TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  booked: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['in_consultation', 'no_show'],
  in_consultation: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

/**
 * Single authoritative appointment state machine.
 * - booked -> checked_in | cancelled | no_show
 * - checked_in -> in_consultation | no_show
 * - in_consultation -> completed
 * Any other move is illegal and returns HTTP 409.
 */
export function canTransition(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * Normalizes Indian mobile numbers (e.g. 9876543210, 09876543210, +919876543210)
 * into strict E.164 format (+91XXXXXXXXXX). Returns null if invalid.
 */
export function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/[\s\-()]/g, '');
  const stripped = digits.startsWith('+') ? digits.slice(1) : digits;

  if (/^[6-9]\d{9}$/.test(stripped)) {
    return `+91${stripped}`;
  }
  if (/^0[6-9]\d{9}$/.test(stripped)) {
    return `+91${stripped.slice(1)}`;
  }
  if (/^91[6-9]\d{9}$/.test(stripped)) {
    return `+${stripped}`;
  }
  return null;
}
