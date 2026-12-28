import { z } from 'zod';
import { FAIRNESS_POLICIES, QUEUE_REASON_CODES } from '../constants.js';
import { indianPhoneSchema } from './auth.schema.js';

export const createServiceSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional(),
  durationMinutes: z.number().int().min(5).max(60),
  bufferMinutes: z.number().int().min(0).max(30).default(0),
});

export const updateServiceSchema = createServiceSchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const joinWaitlistSchema = z.object({
  doctorId: z.string().uuid(),
  visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  serviceId: z.string().uuid().optional(),
});

export const qrCheckInSchema = z.object({
  code: z.string().trim().min(4).max(512),
});

export const queueOverrideSchema = z.object({
  queuePriority: z.number().int().min(0).max(100),
  reason: z.string().trim().min(3).max(200),
  reasonCode: z.enum(QUEUE_REASON_CODES).default('priority_override'),
});

export const queueNoteSchema = z.object({
  adminNote: z.string().trim().max(240),
});

export const fairnessPolicyUpdateSchema = z.object({
  gracePeriodMinutes: z.number().int().min(0).max(60).optional(),
  fairnessPolicy: z.enum(FAIRNESS_POLICIES).optional(),
});

export const updatePatientPreferencesSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  optedOut: z.boolean().optional(),
  preferredLocale: z.enum(['en', 'te', 'hi']).optional(),
  quietHoursStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
  quietHoursEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .optional(),
});

export const submitFeedbackSchema = z.object({
  appointmentId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(500).optional(),
});

export const updateClinicProfileSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  address: z.string().trim().min(4).max(240).optional(),
  phone: z.string().trim().min(8).max(20).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  settings: z
    .object({
      autoNoShowMinutes: z.number().int().min(10).max(180).nullable().optional(),
      defaultGraceMinutes: z.number().int().min(0).max(60).optional(),
      defaultFairnessPolicy: z.enum(FAIRNESS_POLICIES).optional(),
    })
    .optional(),
});

export const createClinicOnboardingSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens'),
  address: z.string().trim().min(4).max(240),
  phone: indianPhoneSchema,
  timezone: z.string().trim().min(3).max(60).default('Asia/Kolkata'),
  description: z.string().trim().max(400).nullable().optional(),
  adminName: z.string().trim().min(2).max(80),
  adminEmail: z.string().trim().email().max(120),
  adminPhone: indianPhoneSchema,
  adminPassword: z.string().min(8).max(100),
});

export const staffPermissionsInputSchema = z
  .object({
    canOverrideQueue: z.boolean().optional(),
    canExportAnalytics: z.boolean().optional(),
    canManageServices: z.boolean().optional(),
    canReassignDoctors: z.boolean().optional(),
    canManageStaff: z.boolean().optional(),
  })
  .optional();

export const createStaffMemberSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  phone: indianPhoneSchema,
  password: z.string().min(8).max(100),
  role: z.enum(['receptionist', 'admin']),
  permissions: staffPermissionsInputSchema,
});

export const updateStaffMemberSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  role: z.enum(['receptionist', 'admin']).optional(),
  isActive: z.boolean().optional(),
  permissions: staffPermissionsInputSchema,
});

export const shiftHandoverSchema = z.object({
  shiftLabel: z.string().trim().min(2).max(40),
  summary: z.string().trim().min(5).max(800),
  openActionItems: z.string().trim().max(500).optional(),
});

export const updateDoctorRoomSchema = z.object({
  roomLabel: z.string().trim().max(40).nullable(),
});

export const upsertNotificationTemplateSchema = z.object({
  type: z.enum([
    'confirmation',
    'reminder_24h',
    'reminder_2h',
    'turn_near',
    'delay_notice',
    'waitlist_offer',
    'cancellation',
    'reschedule',
  ]),
  locale: z.enum(['en', 'te', 'hi']),
  channel: z.enum(['whatsapp', 'sms']).default('whatsapp'),
  body: z.string().trim().min(5).max(1000),
  isActive: z.boolean().optional(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type JoinWaitlistInput = z.infer<typeof joinWaitlistSchema>;
export type QueueOverrideInput = z.infer<typeof queueOverrideSchema>;
export type UpdatePatientPreferencesInput = z.infer<typeof updatePatientPreferencesSchema>;
export type SubmitFeedbackInput = z.infer<typeof submitFeedbackSchema>;
export type UpdateClinicProfileInput = z.infer<typeof updateClinicProfileSchema>;
export type CreateClinicOnboardingInput = z.infer<typeof createClinicOnboardingSchema>;
export type CreateStaffMemberInput = z.infer<typeof createStaffMemberSchema>;
export type UpdateStaffMemberInput = z.infer<typeof updateStaffMemberSchema>;
export type ShiftHandoverInput = z.infer<typeof shiftHandoverSchema>;
export type UpdateDoctorRoomInput = z.infer<typeof updateDoctorRoomSchema>;
export type UpsertNotificationTemplateInput = z.infer<typeof upsertNotificationTemplateSchema>;
