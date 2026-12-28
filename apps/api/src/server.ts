import http from 'node:http';
import { createApp } from './app.js';
import { prisma } from './config/db.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { redis } from './config/redis.js';
import { closeQueues } from './jobs/queues.js';
import { closeSocketServer, initSocketServer } from './realtime/socket.js';

const app = createApp();
const server = http.createServer(app);

async function start(): Promise<void> {
  await initSocketServer(server);
  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'ClinicQ API + Socket.io listening');
  });
}

function shutdown(signal: string): void {
  logger.info({ signal }, 'Shutting down ClinicQ API gracefully');
  server.close(() => {
    void (async () => {
      await closeSocketServer();
      await closeQueues();
      await prisma.$disconnect();
      redis.disconnect();
      process.exit(0);
    })();
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start().catch((err) => {
  logger.error({ err }, 'API failed to start');
  process.exit(1);
});
