import { Worker } from 'bullmq';
import { prisma } from '../config/db.js';
import { logger } from '../config/logger.js';
import { createBullRedisConnection } from '../config/redis.js';
import { getQueues, MAINTENANCE_QUEUE_NAME } from './queues.js';

/**
 * Nightly job: recomputes each active doctor's `avgConsultMinutes` from
 * their last 20 completed consultations (with valid consult start/end timestamps).
 */
export async function recomputeDoctorAverages(): Promise<number> {
  const doctors = await prisma.doctor.findMany({
    where: { isActive: true },
    select: { id: true },
  });

  let updatedCount = 0;
  for (const doc of doctors) {
    const recent = await prisma.appointment.findMany({
      where: {
        doctorId: doc.id,
        status: 'completed',
        consultStartedAt: { not: null },
        consultEndedAt: { not: null },
      },
      orderBy: { consultEndedAt: 'desc' },
      take: 20,
      select: { consultStartedAt: true, consultEndedAt: true },
    });

    const durations = recent
      .map((a) => (a.consultEndedAt!.getTime() - a.consultStartedAt!.getTime()) / 60_000)
      .filter((m) => Number.isFinite(m) && m > 0 && m <= 120);

    if (durations.length > 0) {
      const avg = Math.max(
        2,
        Math.round(durations.reduce((sum, m) => sum + m, 0) / durations.length),
      );
      await prisma.doctor.update({
        where: { id: doc.id },
        data: { avgConsultMinutes: avg },
      });
      updatedCount += 1;
    }
  }

  return updatedCount;
}

export async function startNightlyMaintenanceWorker() {
  try {
    const { maintenanceQueue } = getQueues();
    await maintenanceQueue.upsertJobScheduler(
      'nightly-consult-avg',
      { pattern: '30 20 * * *' }, // 02:00 IST (20:30 UTC)
      { name: 'recompute-doctor-averages', data: {} },
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'Nightly maintenance scheduler registration failed; continuing safely',
    );
  }

  const conn = createBullRedisConnection();
  const worker = new Worker(
    MAINTENANCE_QUEUE_NAME,
    async () => {
      const count = await recomputeDoctorAverages();
      logger.info({ updatedDoctors: count }, 'Nightly doctor consult averages recomputed');
    },
    { connection: conn, concurrency: 1 },
  );

  return {
    async close() {
      await worker.close();
      conn.disconnect();
    },
  };
}
