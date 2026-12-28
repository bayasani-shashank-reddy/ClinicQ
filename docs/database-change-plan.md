# ClinicQ — Database Change Plan & Migration Architecture

**Engine:** PostgreSQL 16 (`timestamptz` UTC everywhere, Prisma ORM v5)  
**Constraint:** Preserve all existing tables, seed records, and prior migrations (`20261125055846_init`, `20261125055900_partial_indexes`). All schema extensions must be **strictly additive** (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, backfill before unique constraints).

---

## 1. Evaluation of All 13 Candidate Tables

| Candidate Table                            |             Decision             | Rationale & Scope                                                                                                                                                                                 |
| :----------------------------------------- | :------------------------------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`clinic_services`**                      |       **CREATE (Phase 2)**       | Enables `FR-24` & `FR-25` (configurable consultation categories, durations, and buffer times per clinic without overloading `doctors`).                                                           |
| **`appointment_waitlist`**                 |       **CREATE (Phase 2)**       | Enables `FR-34`, `FR-35`, `FR-36`, `FR-37` (FIFO waitlist per doctor/date with 15-minute timed `offered` holds when slots cancel).                                                                |
| **`queue_events`**                         |       **CREATE (Phase 1)**       | Enables `FR-20`, `FR-44`, `FR-49` (immutable chronological timeline of check-in, call-next, pause, resume, override, completion, no-show with `event_seq` & reason codes).                        |
| **`notification_outbox`**                  |       **CREATE (Phase 1)**       | Enables **Transactional Outbox Pattern** (written inside the booking/queue DB transaction so notifications never vanish if Redis/Node fails post-commit) and supports `FR-65` DLQ tracking.       |
| **`webhook_events`**                       |       **CREATE (Phase 1)**       | Enables **Idempotent Webhook Inbox** (`FR-66`): `UNIQUE (provider, event_key)` deduplicates duplicate Meta WhatsApp & MSG91 webhook deliveries cleanly.                                           |
| **`notification_templates`**               |       **CREATE (Phase 2)**       | Enables `FR-60` (clinic-customizable multilingual WhatsApp/SMS templates for `en`, `te`, `hi` with safe fallback to built-in defaults).                                                           |
| **`user_sessions`**                        |       **CREATE (Phase 2)**       | Enables `FR-75` & `FR-76` (durable metadata for active JWT refresh sessions: `jti`, `user_agent`, `ip_address`, `last_used_at`, `revoked_at`).                                                    |
| **`patient_feedback`**                     |       **CREATE (Phase 3)**       | Captures post-consultation 1–5 star clinic/doctor experience ratings (`appointment_id` unique) with zero clinical/EMR fields.                                                                     |
| **`system_health_events`**                 |       **CREATE (Phase 3)**       | Records backup verification drills (`FR-82`), circuit-breaker state transitions, and Redis outage recovery summaries (`FR-81`).                                                                   |
| **`otp_challenges`** _(Extra Reliability)_ |       **CREATE (Phase 1)**       | Enables **PostgreSQL OTP Fallback** (Section 5C) so patient OTP sign-in continues functioning smoothly when Redis is down.                                                                        |
| **`staff_invitations`**                    |  **DEFER (Backlog - Phase 3)**   | Keep in backlog per Phase 2/3 priority split (`FR-29`); current Admin doctor/staff creation covers operational onboarding cleanly without redundant invitation tokens yet.                        |
| **`schedule_versions`**                    |  **DEFER (Backlog - Phase 3)**   | Keep in backlog (`FR-26`); direct transactional `doctor_schedules` + `audit_logs` serves V1/V2 clinics cleanly without draft-publish overhead.                                                    |
| **`support_tickets`**                      |  **DEFER (Backlog - Phase 3)**   | Operational clinic support remains external; `system_health_events` + `audit_logs` cover internal incident tracing cleanly.                                                                       |
| **`clinic_feature_flags`**                 | **FOLD INTO `clinics.settings`** | Adding JSONB `settings` column on `clinics` stores feature toggles (`autoNoShowMinutes`, `defaultGraceMinutes`, `voiceAnnouncements`, `quietHoursEnabled`) without an unnecessary 1:1 join table. |

---

## 2. Extensions to Existing Tables

| Existing Table      | Additive Columns / Constraints                                                                                                                                                                                                                                                                                                                            | Purpose                                                                                                                                                                                             |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`clinics`**       | `description TEXT`, `settings JSONB DEFAULT '{}'::jsonb`                                                                                                                                                                                                                                                                                                  | `FR-23` public profile summary & `FR-61` clinic-specific rules / feature flags.                                                                                                                     |
| **`users`**         | `quiet_hours_start TEXT`, `quiet_hours_end TEXT`, `preferred_locale TEXT DEFAULT 'en'`                                                                                                                                                                                                                                                                    | `FR-60` multilingual messaging locale & `FR-62` quiet hours deferral.                                                                                                                               |
| **`doctor_days`**   | `next_token_no INT NOT NULL DEFAULT 0`, `event_seq BIGINT NOT NULL DEFAULT 0`, `pause_started_at TIMESTAMPTZ`, `pause_duration_minutes INT`, `grace_period_minutes INT NOT NULL DEFAULT 15`, `fairness_policy TEXT NOT NULL DEFAULT 'scheduled_first'`                                                                                                    | **Phase 1 Critical Correctness:** Atomic row-locked token allocation (`5A`), WebSocket `event_seq` recovery (`Tech #9`), pause-aware wait estimates (`5D`), and configurable fairness rules (`5E`). |
| **`appointments`**  | `service_id UUID REFERENCES clinic_services(id)`, `ref_code TEXT UNIQUE`, `status_reason TEXT`, `admin_note TEXT`, `queue_priority INT NOT NULL DEFAULT 0`, `is_late_arrival BOOLEAN NOT NULL DEFAULT false`, `predicted_wait_min INT`, `predicted_wait_max INT`, `actual_wait_minutes DOUBLE PRECISION` + **`UNIQUE (doctor_id, visit_date, token_no)`** | **Phase 1 & 2:** Strict uniqueness of tokens per doctor & date (`5A`), QR reference lookup (`FR-38/40`), wait-time MAE calibration (`5D` / `Tech #16`), and fairness overrides (`FR-20/42`).        |
| **`notifications`** | `outbox_id UUID UNIQUE`, `locale TEXT DEFAULT 'en'`, `dead_lettered_at TIMESTAMPTZ`                                                                                                                                                                                                                                                                       | Links delivery history directly to transactional outbox & DLQ tracking (`FR-64`, `FR-65`).                                                                                                          |
| **`audit_logs`**    | `previous_hash TEXT`, `entry_hash TEXT`                                                                                                                                                                                                                                                                                                                   | **Tamper-evident hash chaining** (`Tech #23`) without modifying existing log insertion compatibility.                                                                                               |

---

## 3. Safe Migration Strategy (Zero Data Loss)

Before applying `CREATE UNIQUE INDEX one_token_per_doctor_day ON appointments (doctor_id, visit_date, token_no)`:

1. Create new columns with safe defaults (`NULL` or `DEFAULT 0`).
2. Backfill `doctor_days.next_token_no` from existing `MAX(token_no)` per `(doctor_id, visit_date)`.
3. Backfill `appointments.ref_code` deterministically (`'CQ-' || UPPER(SUBSTRING(REPLACE(id::text, '-', ''), 1, 6))`) for existing seeded/historical rows before adding `UNIQUE (ref_code)`.
4. Verify no legacy duplicate `(doctor_id, visit_date, token_no)` exists before creating the unique index (using a safe migration DO block that renumbers only conflicting legacy rows if any existed).
5. Preserve `20261125055900_partial_indexes` untouched (`one_booking_per_slot`, `one_booking_per_request`, `appointments_doctor_visit_status_idx`).

---

## 4. Row-Level Security (RLS) Evaluation

ClinicQ supports public unauthenticated discovery routes (`/clinics`, `/board/:slug`, `/doctors/:id/slots`) alongside tenant-scoped staff APIs (`/doctors`, `/queue/*`, `/analytics/*`). Enabling forced RLS on `clinics`/`appointments` for the single Prisma DB role would break public discovery unless a secondary bypass role or explicit session variable (`app.tenant_mode = 'public'`) is injected on every query.  
**Decision:** Keep strict server-side `clinicId` WHERE clauses + `requireClinicAccess` RBAC middleware + automated cross-tenant integration tests (`clinicSetup.test.ts`, `queue.test.ts`, `analytics.test.ts`) as the enforced security boundary, while isolating direct SQL views if a BI/reporting DB user is added later.
