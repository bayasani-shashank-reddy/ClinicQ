import { z } from 'zod';
import { indianPhoneSchema } from './auth.schema.js';

export const createDoctorSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  phone: indianPhoneSchema,
  password: z.string().min(8).max(128),
  specialization: z.string().trim().min(2).max(80),
  slotMinutes: z.number().int().min(5).max(60),
  avgConsultMinutes: z.number().int().min(2).max(120).default(10),
  roomLabel: z.string().trim().max(40).nullable().optional(),
});

export const updateDoctorSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    specialization: z.string().trim().min(2).max(80).optional(),
    slotMinutes: z.number().int().min(5).max(60).optional(),
    avgConsultMinutes: z.number().int().min(2).max(120).optional(),
    roomLabel: z.string().trim().max(40).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided',
  });

export type CreateDoctorInput = z.infer<typeof createDoctorSchema>;
export type UpdateDoctorInput = z.infer<typeof updateDoctorSchema>;
