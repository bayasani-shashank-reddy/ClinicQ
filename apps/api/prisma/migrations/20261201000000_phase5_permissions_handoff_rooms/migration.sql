-- Phase 5: system_admin role, granular staff permissions, doctor rooms & draft schedules,
-- leave approval workflow, and receptionist shift handovers.

ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'system_admin';

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "permissions" JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "doctors"
  ADD COLUMN IF NOT EXISTS "room_label" TEXT,
  ADD COLUMN IF NOT EXISTS "draft_ranges" JSONB;

ALTER TABLE "schedule_exceptions"
  ADD COLUMN IF NOT EXISTS "approval_status" TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS "requested_by_user_id" UUID;

ALTER TABLE "doctor_days"
  ADD COLUMN IF NOT EXISTS "room_label" TEXT;

CREATE TABLE IF NOT EXISTS "shift_handovers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "clinic_id" UUID NOT NULL,
  "author_user_id" UUID NOT NULL,
  "shift_label" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "open_action_items" TEXT,
  "pending_count_snapshot" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "shift_handovers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shift_handovers_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "shift_handovers_author_user_id_fkey"
    FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "shift_handovers_clinic_id_created_at_idx"
  ON "shift_handovers"("clinic_id", "created_at");
