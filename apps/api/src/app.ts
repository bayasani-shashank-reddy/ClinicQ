import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { prisma } from './config/db.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { isRedisAvailable, redis } from './config/redis.js';
import { openApiSpec } from './docs/openapi.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { adminHealthRouter } from './modules/admin/systemHealth.routes.js';
import { analyticsRouter } from './modules/analytics/routes.js';
import { appointmentsRouter, slotHoldsRouter } from './modules/appointments/routes.js';
import { authRouter } from './modules/auth/routes.js';
import { clinicsRouter } from './modules/clinics/routes.js';
import { doctorsRouter } from './modules/doctors/routes.js';
import { feedbackRouter } from './modules/feedback/routes.js';
import { notificationsRouter } from './modules/notifications/routes.js';
import { boardRouter, queueRouter, walkInsRouter } from './modules/queue/routes.js';
import { schedulesRouter } from './modules/schedules/routes.js';
import { servicesRouter } from './modules/services/routes.js';
import { slotsBrowseRouter } from './modules/slots/routes.js';
import { staffRouter } from './modules/staff/routes.js';
import { waitlistRouter } from './modules/waitlist/routes.js';
import { voiceRouter } from './modules/voice/routes.js';
import { webhooksRouter } from './modules/webhooks/routes.js';
import { AppError } from './utils/AppError.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(requestIdMiddleware);
  app.use(
    pinoHttp({
      logger,
      customProps: (req) => ({ requestId: req.requestId }),
    }),
  );
  app.use(
    helmet({
      contentSecurityPolicy: false,
    }),
  );
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'clinicq-api' });
  });

  app.get('/ready', async (_req, res) => {
    await prisma.$runCommandRaw({ ping: 1 });
    let redisOk = false;
    if (isRedisAvailable()) {
      try {
        redisOk = (await redis.ping()) === 'PONG';
      } catch {
        redisOk = false;
      }
    }
    res.status(200).json({ status: 'ready', mongodb: 'ok', redis: redisOk ? 'ok' : 'degraded' });
  });

  app.get('/openapi.json', (_req, res) => {
    res.status(200).json(openApiSpec);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const webDist = path.resolve(__dirname, '../../web/dist');
  const hasWebDist = env.SERVE_WEB_DIST && fs.existsSync(webDist);

  // In single-service mode, browser HTML navigations to SPA paths that share a prefix
  // with API routes (/appointments, /notifications, /board/:clinicSlug) must serve index.html.
  if (hasWebDist) {
    app.use((req, res, next) => {
      const wantsHtml =
        req.method === 'GET' &&
        Boolean(req.headers.accept?.includes('text/html')) &&
        (req.path === '/appointments' ||
          req.path === '/notifications' ||
          req.path.startsWith('/board/'));
      if (wantsHtml) {
        res.sendFile(path.join(webDist, 'index.html'));
        return;
      }
      next();
    });
  }

  app.use('/auth', authRouter);
  app.use('/clinics', clinicsRouter);
  app.use('/doctors', doctorsRouter);
  app.use('/doctors', schedulesRouter);
  app.use('/doctors', slotsBrowseRouter);
  app.use('/slots', slotHoldsRouter);
  app.use('/appointments', appointmentsRouter);
  app.use('/queue', queueRouter);
  app.use('/walk-ins', walkInsRouter);
  app.use('/board', boardRouter);
  app.use('/webhooks', webhooksRouter);
  app.use('/services', servicesRouter);
  app.use('/staff', staffRouter);
  app.use('/waitlist', waitlistRouter);
  app.use('/voice', voiceRouter);
  app.use('/notifications', notificationsRouter);
  app.use('/analytics', analyticsRouter);
  app.use('/feedback', feedbackRouter);
  app.use('/admin', adminHealthRouter);

  if (hasWebDist) {
    app.use(express.static(webDist));
    app.get('/{*splat}', (req, res, next) => {
      if (
        req.path.startsWith('/auth') ||
        req.path.startsWith('/clinics') ||
        req.path.startsWith('/doctors') ||
        req.path.startsWith('/slots') ||
        req.path.startsWith('/appointments') ||
        req.path.startsWith('/queue') ||
        req.path.startsWith('/walk-ins') ||
        req.path.startsWith('/board/') ||
        req.path.startsWith('/webhooks') ||
        req.path.startsWith('/services') ||
        (req.path.startsWith('/staff/') && Boolean(req.headers.accept?.includes('application/json'))) ||
        req.path.startsWith('/waitlist') ||
        req.path.startsWith('/voice') ||
        req.path.startsWith('/notifications') ||
        req.path.startsWith('/analytics') ||
        req.path.startsWith('/feedback') ||
        (req.path.startsWith('/admin/') && Boolean(req.headers.accept?.includes('application/json'))) ||
        req.path.startsWith('/socket.io') ||
        req.path.startsWith('/docs') ||
        req.path === '/openapi.json' ||
        req.path === '/health' ||
        req.path === '/ready'
      ) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use((_req, _res, next) => {
    next(new AppError(404, 'NOT_FOUND', 'Route not found'));
  });

  app.use(errorHandler);

  return app;
}
