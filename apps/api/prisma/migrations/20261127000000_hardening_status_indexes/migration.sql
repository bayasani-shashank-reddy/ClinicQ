-- Additive Hardening Migration: enums, slot covering index & webhook durability
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'cancellation';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'reschedule';

ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'sending';
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'retry_scheduled';

-- Covering partial index to accelerate GET /doctors/:id/slots availability queries
CREATE INDEX IF NOT EXISTS appointments_doctor_visit_active_slot_idx
  ON appointments (doctor_id, visit_date, slot_start)
  WHERE status <> 'cancelled';
