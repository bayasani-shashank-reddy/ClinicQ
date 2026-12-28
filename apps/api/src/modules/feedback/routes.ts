import { Router, type Request, type Response } from 'express';
import { submitFeedbackSchema, type SubmitFeedbackInput } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';

export const feedbackRouter = Router();

feedbackRouter.post(
  '/',
  requireAuth,
  requireRole('patient'),
  validate({ body: submitFeedbackSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const body = req.body as SubmitFeedbackInput;
    const appt = await prisma.appointment.findFirst({
      where: { id: body.appointmentId, patientId: req.user!.sub },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }
    if (appt.status !== 'completed') {
      throw new AppError(
        409,
        'NOT_COMPLETED',
        'Feedback can only be submitted after visit completion',
      );
    }

    try {
      const feedback = await prisma.patientFeedback.create({
        data: {
          clinicId: appt.clinicId,
          doctorId: appt.doctorId,
          appointmentId: appt.id,
          patientId: req.user!.sub,
          rating: body.rating,
          comment: body.comment ?? null,
        },
      });
      res.status(201).json({ feedback });
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw new AppError(409, 'FEEDBACK_EXISTS', 'Feedback already submitted for this visit');
      }
      throw err;
    }
  },
);

feedbackRouter.get(
  '/clinic',
  requireAuth,
  requireRole('admin', 'doctor'),
  async (req: Request, res: Response): Promise<void> => {
    const items = await prisma.patientFeedback.findMany({
      where: { clinicId: req.user!.clinicId! },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        rating: true,
        comment: true,
        createdAt: true,
        doctor: { select: { user: { select: { name: true } } } },
      },
    });
    res.status(200).json({ feedback: items });
  },
);
