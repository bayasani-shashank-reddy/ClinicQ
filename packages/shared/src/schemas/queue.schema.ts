import { z } from 'zod';

export const pauseQueueSchema = z.object({
  delayMinutes: z.number().int().min(5).max(180).optional(),
  delayMessage: z.string().trim().max(200).optional(),
  notifyPatients: z.boolean().optional().default(false),
});

export const queueMineQuerySchema = z.object({
  appointmentId: z.string().uuid().optional(),
});

export type PauseQueueInput = z.infer<typeof pauseQueueSchema>;
export type QueueMineQueryInput = z.infer<typeof queueMineQuerySchema>;
