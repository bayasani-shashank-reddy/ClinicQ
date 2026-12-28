import { z } from 'zod';

export const VOICE_LANGUAGES = ['en-IN', 'te-IN', 'hi-IN'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

export const VOICE_INTENTS = [
  'book',
  'find_slots',
  'search_doctors',
  'search_clinics',
  'upcoming',
  'history',
  'queue_status',
  'cancel',
  'reschedule',
  'unknown',
] as const;
export type VoiceIntent = (typeof VOICE_INTENTS)[number];

export const TIME_PREFERENCES = ['morning', 'afternoon', 'evening', 'any'] as const;
export type TimePreference = (typeof TIME_PREFERENCES)[number];

export const VOICE_DATE_ERRORS = ['past', 'invalid'] as const;
export type VoiceDateError = (typeof VOICE_DATE_ERRORS)[number];

export const voiceEntitiesSchema = z.object({
  clinic: z.string().trim().min(1).max(120).nullable().default(null),
  doctor: z.string().trim().min(1).max(120).nullable().default(null),
  specialization: z.string().trim().min(1).max(80).nullable().default(null),
  service: z.string().trim().min(1).max(80).nullable().default(null),
  dateText: z.string().trim().min(1).max(60).nullable().default(null),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .default(null),
  dateError: z.enum(VOICE_DATE_ERRORS).nullable().default(null),
  timePreference: z.enum(TIME_PREFERENCES).default('any'),
  exactTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null),
  area: z.string().trim().min(1).max(100).nullable().default(null),
  nearMe: z.boolean().default(false),
  appointmentRef: z
    .string()
    .regex(/^CQ-[A-Z0-9]{4,12}$/i)
    .nullable()
    .default(null),
  language: z.enum(VOICE_LANGUAGES),
});

export type VoiceEntities = z.infer<typeof voiceEntitiesSchema>;

export const parsedVoiceIntentSchema = z.object({
  intent: z.enum(VOICE_INTENTS),
  rawText: z.string().max(600),
  language: z.enum(VOICE_LANGUAGES),
  entities: voiceEntitiesSchema,
  confidence: z.number().min(0).max(1),
  needsMedicalDisclaimer: z.boolean().default(false),
  containsSensitiveInput: z.boolean().default(false),
  isAmbiguous: z.boolean().default(false),
});

export type ParsedVoiceIntent = z.infer<typeof parsedVoiceIntentSchema>;

export const voiceContextSchema = z.object({
  clinicId: z.string().uuid().optional().nullable(),
  doctorId: z.string().uuid().optional().nullable(),
  serviceId: z.string().uuid().optional().nullable(),
  visitDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  timePreference: z.enum(TIME_PREFERENCES).optional().nullable(),
  exactTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .nullable(),
  selectedSlotStart: z.string().datetime({ offset: true }).optional().nullable(),
  pendingAction: z.enum(['book', 'cancel', 'reschedule']).optional().nullable(),
  pendingAppointmentId: z.string().uuid().optional().nullable(),
  lastIntent: z.enum(VOICE_INTENTS).optional().nullable(),
  lastLanguage: z.enum(VOICE_LANGUAGES).optional().nullable(),
  awaitingField: z
    .enum(['clinic', 'doctor', 'service', 'date', 'slot', 'area', 'appointment'])
    .optional()
    .nullable(),
});

export type VoiceContext = z.infer<typeof voiceContextSchema>;

export const voiceResolveRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(500).optional(),
    parsedIntent: parsedVoiceIntentSchema.optional(),
    language: z.enum(VOICE_LANGUAGES).default('en-IN'),
    context: voiceContextSchema.optional(),
    /** Optional client hint to jump directly to a chosen option during follow-up clicks. */
    selection: z
      .object({
        clinicId: z.string().uuid().optional(),
        doctorId: z.string().uuid().optional(),
        serviceId: z.string().uuid().optional(),
        visitDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        slotStart: z.string().datetime({ offset: true }).optional(),
        appointmentId: z.string().uuid().optional(),
        area: z.string().trim().min(2).max(100).optional(),
      })
      .optional(),
  })
  .refine(
    (data) => Boolean(data.text || data.parsedIntent || data.selection),
    'Provide text, parsedIntent, or selection',
  );

export type VoiceResolveRequest = z.infer<typeof voiceResolveRequestSchema>;

export interface VoiceClinicOption {
  id: string;
  name: string;
  address: string;
  slug: string;
  timezone: string;
}

export interface VoiceDoctorOption {
  id: string;
  clinicId: string;
  clinicName: string;
  name: string;
  specialization: string;
  roomLabel: string | null;
  slotMinutes: number;
}

export interface VoiceServiceOption {
  id: string;
  clinicId: string;
  name: string;
  durationMinutes: number;
}

export interface VoiceSlotOption {
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  visitDate: string;
  timezone: string;
  recommended?: boolean;
  recommendationReason?: string | null;
}

export interface VoiceAppointmentSummary {
  id: string;
  refCode: string | null;
  clinicId: string;
  clinicName: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  timezone: string;
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  status: string;
  canModify: boolean;
}

export interface VoiceQueueStatusSummary {
  appointmentId: string;
  doctorName: string;
  clinicName: string;
  roomLabel: string | null;
  yourToken: number;
  nowServingToken: number;
  patientsAhead: number;
  status: string;
  queueStatus: string;
  delayNote: string | null;
  waitMin: number;
  waitMax: number;
}

export interface VoiceConfirmationCard {
  action: 'book' | 'cancel' | 'reschedule';
  idempotencyKey: string;
  clinic: { id: string; name: string; timezone: string };
  doctor: { id: string; name: string; specialization: string; roomLabel?: string | null };
  service: { id: string; name: string; durationMinutes: number } | null;
  date: string;
  slotStart: string;
  slotEnd: string;
  tokenNo: number;
  patientName: string;
  appointmentId?: string;
  refCode?: string | null;
  previousSlotStart?: string;
  cutoffOk: boolean;
}

export interface VoiceClarification {
  field: 'clinic' | 'doctor' | 'service' | 'date' | 'slot' | 'area' | 'appointment';
  reason: 'missing' | 'ambiguous' | 'no_coordinates' | 'invalid_date' | 'past_date' | 'not_found';
  options?: Array<{
    label: string;
    value: string;
    subtitle?: string;
    selection?: VoiceResolveRequest['selection'];
  }>;
}

export interface VoiceResolveResponse {
  intent: VoiceIntent;
  language: VoiceLanguage;
  reply: string;
  spokenReply: string;
  needsAuth: boolean;
  needsClarification: boolean;
  needsMedicalDisclaimer: boolean;
  clarification: VoiceClarification | null;
  clinics: VoiceClinicOption[];
  doctors: VoiceDoctorOption[];
  services: VoiceServiceOption[];
  slots: VoiceSlotOption[];
  alternativeSlots: VoiceSlotOption[];
  appointments: {
    upcoming: VoiceAppointmentSummary[];
    past: VoiceAppointmentSummary[];
  } | null;
  queueStatus: VoiceQueueStatusSummary | null;
  confirmation: VoiceConfirmationCard | null;
  nextContext: VoiceContext;
}

export function voiceLanguageToLocale(lang: VoiceLanguage): 'en' | 'te' | 'hi' {
  if (lang.startsWith('te')) return 'te';
  if (lang.startsWith('hi')) return 'hi';
  return 'en';
}

export function localeToVoiceLanguage(locale?: string | null): VoiceLanguage {
  const short = (locale ?? 'en').toLowerCase().split('-')[0];
  if (short === 'te') return 'te-IN';
  if (short === 'hi') return 'hi-IN';
  return 'en-IN';
}
