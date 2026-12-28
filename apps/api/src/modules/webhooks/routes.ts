import { Router } from 'express';
import * as controller from './controller.js';

export const webhooksRouter = Router();

webhooksRouter.get('/whatsapp', controller.verifyWhatsAppChallengeHandler);
webhooksRouter.post('/whatsapp', controller.whatsappWebhookHandler);
webhooksRouter.post('/sms', controller.smsWebhookHandler);
