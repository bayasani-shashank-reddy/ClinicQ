-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'waitlist_offer';

-- CreateEnum
CREATE TYPE "WaitlistStatus" AS ENUM ('waiting', 'offered', 'accepted', 'expired', 'cancelled');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'enqueued', 'sent', 'dlq', 'skipped');

-- AlterTable clinics
ALTER TABLE "clinics"
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "settings" JSONB NOT NULL DEFAULT '{}';

-- AlterTable users
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "preferred_locale" TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS "quiet_hours_start" TEXT,
  ADD COLUMN IF NOT EXISTS "quiet_hours_end" TEXT;

-- CreateTable user_sessions
CREATE TABLE IF NOT EXISTS "user_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "jti" TEXT NOT NULL,
    "user_agent" TEXT,
    "ip_address" TEXT,
    "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable otp_challenges
CREATE TABLE IF NOT EXISTS "otp_challenges" (
    "phone" TEXT NOT NULL,
    "otp_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("phone")
);

-- CreateTable clinic_services
CREATE TABLE IF NOT EXISTS "clinic_services" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "duration_minutes" INTEGER NOT NULL,
    "buffer_minutes" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "clinic_services_pkey" PRIMARY KEY ("id")
);

-- AlterTable appointments
ALTER TABLE "appointments"
  ADD COLUMN IF NOT EXISTS "service_id" UUID,
  ADD COLUMN IF NOT EXISTS "ref_code" TEXT,
  ADD COLUMN IF NOT EXISTS "status_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "admin_note" TEXT,
  ADD COLUMN IF NOT EXISTS "queue_priority" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "is_late_arrival" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "predicted_wait_min" INTEGER,
  ADD COLUMN IF NOT EXISTS "predicted_wait_max" INTEGER,
  ADD COLUMN IF NOT EXISTS "actual_wait_minutes" DOUBLE PRECISION;

-- Backfill deterministic ref_code on existing rows if null
UPDATE "appointments"
SET "ref_code" = 'CQ-' || UPPER(SUBSTRING(REPLACE("id"::text, '-', ''), 1, 8))
WHERE "ref_code" IS NULL;

-- AlterTable doctor_days
ALTER TABLE "doctor_days"
  ADD COLUMN IF NOT EXISTS "next_token_no" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "event_seq" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pause_started_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "pause_duration_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "grace_period_minutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "fairness_policy" TEXT NOT NULL DEFAULT 'scheduled_first';

-- Backfill doctor_days.next_token_no from existing appointments
UPDATE "doctor_days" dd
SET "next_token_no" = GREATEST(
  dd."next_token_no",
  COALESCE(
    (SELECT MAX(a."token_no") FROM "appointments" a WHERE a."doctor_id" = dd."doctor_id" AND a."visit_date" = dd."visit_date"),
    0
  )
);

-- CreateTable queue_events
CREATE TABLE IF NOT EXISTS "queue_events" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "visit_date" DATE NOT NULL,
    "appointment_id" UUID,
    "actor_user_id" UUID,
    "event_type" TEXT NOT NULL,
    "event_seq" BIGINT NOT NULL,
    "reason_code" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "queue_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable appointment_waitlist
CREATE TABLE IF NOT EXISTS "appointment_waitlist" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "service_id" UUID,
    "visit_date" DATE NOT NULL,
    "status" "WaitlistStatus" NOT NULL DEFAULT 'waiting',
    "offered_slot_start" TIMESTAMPTZ(6),
    "offered_slot_end" TIMESTAMPTZ(6),
    "offer_expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "appointment_waitlist_pkey" PRIMARY KEY ("id")
);

-- AlterTable notifications
ALTER TABLE "notifications"
  ADD COLUMN IF NOT EXISTS "outbox_id" UUID,
  ADD COLUMN IF NOT EXISTS "locale" TEXT NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS "dead_lettered_at" TIMESTAMPTZ(6);

-- CreateTable notification_outbox
CREATE TABLE IF NOT EXISTS "notification_outbox" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "scheduled_for" TIMESTAMPTZ(6) NOT NULL,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable webhook_events
CREATE TABLE IF NOT EXISTS "webhook_events" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processed',
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable notification_templates
CREATE TABLE IF NOT EXISTS "notification_templates" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "channel" "NotificationChannel" NOT NULL DEFAULT 'whatsapp',
    "body" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable patient_feedback
CREATE TABLE IF NOT EXISTS "patient_feedback" (
    "id" UUID NOT NULL,
    "clinic_id" UUID NOT NULL,
    "doctor_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patient_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable system_health_events
CREATE TABLE IF NOT EXISTS "system_health_events" (
    "id" UUID NOT NULL,
    "clinic_id" UUID,
    "component" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_health_events_pkey" PRIMARY KEY ("id")
);

-- AlterTable audit_logs
ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "previous_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "entry_hash" TEXT;

-- CreateIndexes
CREATE UNIQUE INDEX IF NOT EXISTS "user_sessions_jti_key" ON "user_sessions"("jti");
CREATE INDEX IF NOT EXISTS "user_sessions_user_id_revoked_at_idx" ON "user_sessions"("user_id", "revoked_at");
CREATE INDEX IF NOT EXISTS "otp_challenges_expires_at_idx" ON "otp_challenges"("expires_at");
CREATE UNIQUE INDEX IF NOT EXISTS "clinic_services_clinic_id_name_key" ON "clinic_services"("clinic_id", "name");
CREATE INDEX IF NOT EXISTS "clinic_services_clinic_id_is_active_idx" ON "clinic_services"("clinic_id", "is_active");
CREATE UNIQUE INDEX IF NOT EXISTS "appointments_ref_code_key" ON "appointments"("ref_code");
CREATE UNIQUE INDEX IF NOT EXISTS "one_token_per_doctor_day" ON "appointments"("doctor_id", "visit_date", "token_no");
CREATE INDEX IF NOT EXISTS "queue_events_doctor_id_visit_date_event_seq_idx" ON "queue_events"("doctor_id", "visit_date", "event_seq");
CREATE INDEX IF NOT EXISTS "appointment_waitlist_doctor_id_visit_date_status_created_at_idx" ON "appointment_waitlist"("doctor_id", "visit_date", "status", "created_at");
CREATE INDEX IF NOT EXISTS "appointment_waitlist_patient_id_status_idx" ON "appointment_waitlist"("patient_id", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_outbox_id_key" ON "notifications"("outbox_id");
CREATE INDEX IF NOT EXISTS "notification_outbox_status_scheduled_for_idx" ON "notification_outbox"("status", "scheduled_for");
CREATE INDEX IF NOT EXISTS "notification_outbox_clinic_id_created_at_idx" ON "notification_outbox"("clinic_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_events_provider_event_key_key" ON "webhook_events"("provider", "event_key");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_templates_clinic_id_type_locale_channel_key" ON "notification_templates"("clinic_id", "type", "locale", "channel");
CREATE UNIQUE INDEX IF NOT EXISTS "patient_feedback_appointment_id_key" ON "patient_feedback"("appointment_id");
CREATE INDEX IF NOT EXISTS "patient_feedback_clinic_id_doctor_id_idx" ON "patient_feedback"("clinic_id", "doctor_id");
CREATE INDEX IF NOT EXISTS "system_health_events_component_created_at_idx" ON "system_health_events"("component", "created_at");

-- AddForeignKeys
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinic_services" ADD CONSTRAINT "clinic_services_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "clinic_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "queue_events" ADD CONSTRAINT "queue_events_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "queue_events" ADD CONSTRAINT "queue_events_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "queue_events" ADD CONSTRAINT "queue_events_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "queue_events" ADD CONSTRAINT "queue_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_waitlist" ADD CONSTRAINT "appointment_waitlist_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "clinic_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patient_feedback" ADD CONSTRAINT "patient_feedback_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patient_feedback" ADD CONSTRAINT "patient_feedback_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patient_feedback" ADD CONSTRAINT "patient_feedback_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patient_feedback" ADD CONSTRAINT "patient_feedback_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "system_health_events" ADD CONSTRAINT "system_health_events_clinic_id_fkey" FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE SET NULL ON UPDATE CASCADE;
