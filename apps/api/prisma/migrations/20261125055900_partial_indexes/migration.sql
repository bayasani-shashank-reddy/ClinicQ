-- Layer 1 double-booking lock: only one active (non-cancelled) booking per doctor + slot_start
CREATE UNIQUE INDEX one_booking_per_slot
  ON appointments (doctor_id, slot_start)
  WHERE status <> 'cancelled';

-- Idempotent booking retries per patient
CREATE UNIQUE INDEX one_booking_per_request
  ON appointments (patient_id, idempotency_key);

-- High-frequency query indexes
CREATE INDEX appointments_doctor_visit_status_idx
  ON appointments (doctor_id, visit_date, status, token_no);

CREATE INDEX notifications_status_scheduled_idx
  ON notifications (status, scheduled_for);

CREATE INDEX audit_logs_clinic_created_idx
  ON audit_logs (clinic_id, created_at DESC);
