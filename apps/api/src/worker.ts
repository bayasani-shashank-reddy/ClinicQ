import './config/env.js';
import { prisma } from './config/db.js';
import { logger } from './config/logger.js';
import { redis } from './config/redis.js';
import { startNightlyMaintenanceWorker } from './jobs/nightlyAvg.worker.js';
import { closeQueues } from './jobs/queues.js';
import { startRecoveryWorker } from './jobs/recovery.worker.js';
import { startNotificationWorkers } from './jobs/reminder.worker.js';

async function main(): Promise<void> {
  const notificationWorkers = startNotificationWorkers();
  const maintenanceWorker = await startNightlyMaintenanceWorker();
  const recoveryWorker = await startRecoveryWorker();

  logger.info('ClinicQ background workers running');

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'Shutting down ClinicQ worker gracefully');
    void (async () => {
      await notificationWorkers.close();
      await maintenanceWorker.close();
      await recoveryWorker.close();
      await closeQueues();
      await prisma.$disconnect();
      redis.disconnect();
      process.exit(0);
    })();
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error({ err }, 'Worker crashed during startup');
  process.exit(1);
});
