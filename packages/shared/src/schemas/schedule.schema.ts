import { z } from 'zod';
import { EXCEPTION_KINDS } from '../constants.js';

const HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export const scheduleRangeSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    startTime: z.string().regex(HH_MM_REGEX, 'Use 24-hour HH:mm format'),
    endTime: z.string().regex(HH_MM_REGEX, 'Use 24-hour HH:mm format'),
  })
  .refine((r) => timeToMinutes(r.endTime) > timeToMinutes(r.startTime), {
    message: 'End time must be after start time',
    path: ['endTime'],
  });

export const putScheduleSchema = z
  .object({
    ranges: z.array(scheduleRangeSchema).max(28),
  })
  .superRefine((data, ctx) => {
    const byDay = new Map<number, Array<{ start: number; end: number; idx: number }>>();
    data.ranges.forEach((r, idx) => {
      const list = byDay.get(r.weekday) ?? [];
      list.push({
        start: timeToMinutes(r.startTime),
        end: timeToMinutes(r.endTime),
        idx,
      });
      byDay.set(r.weekday, list);
    });

    for (const [weekday, items] of byDay.entries()) {
      const sorted = [...items].sort((a, b) => a.start - b.start);
      for (let i = 1; i < sorted.length; i += 1) {
        const prev = sorted[i - 1]!;
        const curr = sorted[i]!;
        if (curr.start < prev.end) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Overlapping time ranges on weekday ${weekday}`,
            path: ['ranges', curr.idx, 'startTime'],
          });
        }
      }
    }
  });

export const createExceptionSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
    kind: z.enum(EXCEPTION_KINDS),
    startTime: z.string().regex(HH_MM_REGEX, 'Use 24-hour HH:mm format').optional().nullable(),
    endTime: z.string().regex(HH_MM_REGEX, 'Use 24-hour HH:mm format').optional().nullable(),
    note: z.string().trim().max(200).optional().nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === 'custom_hours') {
      if (!val.startTime || !val.endTime) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'startTime and endTime are required for custom_hours',
          path: ['startTime'],
        });
        return;
      }
      if (timeToMinutes(val.endTime) <= timeToMinutes(val.startTime)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'End time must be after start time',
          path: ['endTime'],
        });
      }
    }
  });

export const reassignDoctorSchema = z.object({
  targetDoctorId: z.string().uuid(),
  visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
});

export const bulkClosureSchema = z.object({
  doctorIds: z.array(z.string().uuid()).min(1).max(50).optional(),
  dates: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'))
    .min(1)
    .max(30),
  note: z.string().trim().max(200).optional(),
});

export const leaveApprovalSchema = z.object({
  approvalStatus: z.enum(['approved', 'rejected']),
});

export type ScheduleRangeInput = z.infer<typeof scheduleRangeSchema>;
export type PutScheduleInput = z.infer<typeof putScheduleSchema>;
export type CreateExceptionInput = z.infer<typeof createExceptionSchema>;
export type ReassignDoctorInput = z.infer<typeof reassignDoctorSchema>;
export type BulkClosureInput = z.infer<typeof bulkClosureSchema>;
export type LeaveApprovalInput = z.infer<typeof leaveApprovalSchema>;
