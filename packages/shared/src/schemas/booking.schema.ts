import { z } from 'zod';
import { indianPhoneSchema } from './auth.schema.js';

export const dateQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
});

export const slotHoldSchema = z.object({
  doctorId: z.string().uuid(),
  slotStart: z.string().datetime({ offset: true }),
});

export const createAppointmentSchema = z.object({
  doctorId: z.string().uuid(),
  slotStart: z.string().datetime({ offset: true }),
  serviceId: z.string().uuid().optional().nullable(),
});

export const rescheduleAppointmentSchema = z.object({
  slotStart: z.string().datetime({ offset: true }),
});

export const cancelAppointmentSchema = z.object({
  reason: z.string().trim().max(200).optional(),
});

export const walkInSchema = z.object({
  doctorId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  phone: indianPhoneSchema,
  serviceId: z.string().uuid().optional().nullable(),
  allowOverflow: z.boolean().optional().default(true),
});

export type DateQueryInput = z.infer<typeof dateQuerySchema>;
export type SlotHoldInput = z.infer<typeof slotHoldSchema>;
export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;
export type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;
export type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;
export type WalkInInput = z.infer<typeof walkInSchema>;
