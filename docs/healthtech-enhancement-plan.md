# ClinicQ — HealthTech Enhancement Plan & Phase 0 Repository Audit

**Product:** ClinicQ (`HealthTech: Clinic Queue and Appointment Platform`)  
**Audit Baseline Commit:** `43b49ee`  
**Audit Scope:** Full inspection of `packages/shared`, `apps/api`, `apps/web`, `apps/api/prisma`, `tests/`, `Dockerfile`, and `.github/workflows/ci.yml`.

---

## 1. Phase 0 — Repository Audit & Capability Classification

### 1.1 Existing Functional Requirements Audit (FR-01 to FR-17 & 30 Baseline Capabilities)

| Ref       | Capability / Feature                                       | Classification                                 | Evidence (Verified File Paths & Tests)                                                                                                                                                                       | Known Gaps / Risks                                                                                                                                                                                 |
| :-------- | :--------------------------------------------------------- | :--------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FR-01** | Patient Phone OTP Signup & Login + DPDP Consent            | **IMPLEMENTED** (Partial Redis fallback gap)   | `apps/api/src/modules/auth/service.ts` (`requestPatientOtp`, `verifyPatientOtp`), `apps/web/src/features/auth/OtpLogin.tsx`, `apps/api/tests/integration/auth.test.ts`                                       | Fails with `503 OTP_SERVICE_UNAVAILABLE` if Redis is down; needs PostgreSQL `otp_challenges` fallback.                                                                                             |
| **FR-02** | Staff & Admin Email/Password Auth + JWT + Refresh Rotation | **IMPLEMENTED**                                | `apps/api/src/modules/auth/service.ts` (`loginStaff`, `refreshSession`, `logoutSession`), `apps/api/src/middleware/auth.ts`, `auth.test.ts`                                                                  | Sessions stored only in Redis; no `user_sessions` DB ledger for device/session listing or revocation.                                                                                              |
| **FR-03** | DPDP Data Deletion (`DELETE /auth/me`)                     | **IMPLEMENTED**                                | `apps/api/src/modules/auth/service.ts` (`deleteMyAccount`), `apps/web/src/components/layout/PatientLayout.tsx`, `auth.test.ts`                                                                               | Missing self-service JSON/CSV data export (`FR-78`) and profile correction UI (`FR-79`).                                                                                                           |
| **FR-04** | Clinic & Doctor Public Discovery (Zero PII)                | **IMPLEMENTED**                                | `apps/api/src/modules/clinics/service.ts`, `apps/web/src/features/booking/ClinicList.tsx`, `DoctorList.tsx`, `booking.test.ts`                                                                               | Static clinic metadata only; no rich public profile, services, or verified badges yet.                                                                                                             |
| **FR-05** | 7-Day Appointment Slot Browsing                            | **IMPLEMENTED**                                | `apps/api/src/modules/slots/service.ts`, `apps/web/src/features/booking/SlotGrid.tsx`, `slots.test.ts`                                                                                                       | Works cleanly with split shifts & leave exceptions; grouped Morning/Afternoon/Evening.                                                                                                             |
| **FR-06** | Temporary Redis Slot Holds (120s, Fail-Open)               | **IMPLEMENTED**                                | `apps/api/src/modules/appointments/service.ts` (`holdSlot`, `releaseSlotHold`), `booking.test.ts`                                                                                                            | Verified fail-open when Redis is disconnected (`degraded: true`).                                                                                                                                  |
| **FR-07** | Idempotent Booking & PG Double-Booking Gate                | **IMPLEMENTED** (Token allocation risk)        | `apps/api/src/modules/appointments/service.ts` (`bookAppointment`, `runBookingTx`), `20261125055900_partial_indexes/migration.sql` (`one_booking_per_slot`, `one_booking_per_request`), `booking-50.test.ts` | Slot uniqueness is rock solid (`1/50`), **but** online bookings vs walk-in overflow lack a unified row-locked token counter & `UNIQUE (doctor_id, visit_date, token_no)` constraint.               |
| **FR-08** | Patient Cancel & Atomic Reschedule (60m Cut-Off)           | **IMPLEMENTED**                                | `apps/api/src/modules/appointments/service.ts` (`cancelAppointment`, `rescheduleAppointment`), `apps/web/src/features/appointments/MyAppointments.tsx`, `booking.test.ts`                                    | Cancelled slot reopens for booking, but no automatic waitlist matching/offer trigger yet.                                                                                                          |
| **FR-09** | Real-Time Patient Queue Tracking & Wait Estimate           | **PARTIALLY IMPLEMENTED**                      | `apps/api/src/modules/queue/service.ts`, `apps/api/src/utils/waitTime.ts`, `apps/web/src/features/tracking/LiveToken.tsx`, `waitTime.test.ts`                                                                | Excludes double-counting & cancelled rows, **but** ignores active pause/delay duration, lacks `eventSeq`/snapshot sync on reconnect, and doesn't log predicted vs actual wait for MAE.             |
| **FR-10** | Staff Multi-Doctor Queue Board & Search                    | **IMPLEMENTED**                                | `apps/api/src/modules/queue/service.ts`, `apps/web/src/features/dashboard/QueueBoard.tsx`, `queue.test.ts`                                                                                                   | Lacks queue event timeline, manual override UI with reason codes, and shift handover notes.                                                                                                        |
| **FR-11** | Receptionist Check-In + Audio Chime                        | **IMPLEMENTED**                                | `apps/api/src/modules/queue/service.ts` (`checkInAppointment`), `QueueBoard.tsx`                                                                                                                             | Missing QR pass scan check-in and automatic arrival grace-period / late-arrival handling.                                                                                                          |
| **FR-12** | Walk-In Preview & Overflow Registration                    | **IMPLEMENTED** (Concurrency risk on overflow) | `apps/api/src/modules/queue/service.ts` (`previewWalkInSlot`, `addWalkInPatient`), `WalkInDialog.tsx`, `queue.test.ts`                                                                                       | **Risk:** Overflow path computes `MAX(token_no) + 1` without locking `doctor_days` (`FOR UPDATE`), creating duplicate token risk under concurrent walk-ins.                                        |
| **FR-13** | Doctor Call Next, Complete & No-Show State Machine         | **IMPLEMENTED**                                | `packages/shared/src/utils/transitions.ts` (`canTransition`), `apps/api/src/modules/queue/service.ts`, `transitions.test.ts`                                                                                 | Enforces `booked → checked_in → in_consultation → completed` cleanly; lacks explicit auto-no-show timer & queue fairness overrides.                                                                |
| **FR-14** | Queue Pause & Resume + Delay Broadcast                     | **IMPLEMENTED**                                | `apps/api/src/modules/queue/service.ts` (`pauseDoctorQueue`, `resumeDoctorQueue`), `PauseQueueDialog.tsx`                                                                                                    | Does not persist `pauseStartedAt` / `pauseDurationMinutes` to dynamically shift waiting-time estimates.                                                                                            |
| **FR-15** | Privacy-Protected Waiting-Room TV Display                  | **IMPLEMENTED**                                | `apps/api/src/modules/queue/service.ts` (`getPublicWaitingBoard`), `apps/web/src/features/board/WaitingRoomScreen.tsx`, `clinic-flow.spec.ts`                                                                | Token-only privacy verified; lacks opt-in multilingual voice announcements (`FR-46`).                                                                                                              |
| **FR-16** | Admin Doctor, Schedule & Leave Management                  | **IMPLEMENTED**                                | `apps/api/src/modules/doctors/service.ts`, `schedules/service.ts`, `apps/web/src/features/admin/`, `clinicSetup.test.ts`                                                                                     | Lacks schedule draft/publish versioning, cross-doctor conflict checks, and bulk leave closures.                                                                                                    |
| **FR-17** | WhatsApp/SMS Notifications, Retries, Fallback & Webhooks   | **PARTIALLY IMPLEMENTED**                      | `apps/api/src/jobs/reminder.worker.ts`, `recovery.worker.ts`, `apps/api/src/modules/webhooks/service.ts`, `whatsapp-fallback.test.ts`, `worker-restart.test.ts`, `redis-recovery.test.ts`                    | **Gaps:** Notifications created post-TX (no `notification_outbox`), no Dead-Letter Queue (`clinicq-dlq`), webhooks lack `webhook_events` deduplication inbox, and no quiet-hours rule enforcement. |

### 1.2 Audit of Additional Baseline Operational Features (Items 25–30)

| Item   | Capability                                        | Status          | Evidence                                                                                             |
| :----- | :------------------------------------------------ | :-------------- | :--------------------------------------------------------------------------------------------------- |
| **25** | English, Telugu & Hindi Localization              | **IMPLEMENTED** | `apps/web/src/lib/i18n/locales/{en,te,hi}.json` (286 keys each, runtime toggle `LanguageToggle.tsx`) |
| **26** | Security Audit Logging                            | **IMPLEMENTED** | `apps/api/src/utils/audit.ts`, `audit_logs` table (lacks tamper-evident hash chain)                  |
| **27** | Docker & GitHub Actions CI/CD                     | **IMPLEMENTED** | `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`                                       |
| **28** | Automated Functional, Concurrency & Failure Tests | **IMPLEMENTED** | 14 API test files (27 tests), 2 Web test files (3 tests), Playwright E2E                             |
| **29** | Load & Accessibility Testing                      | **IMPLEMENTED** | `tests/load/k6-booking.js`, `tests/e2e/run-audit.mjs` (Lighthouse Accessibility: `100/100`)          |

---

## 2. Critical Technical Risks & Investigation Findings (Section 5)

1. **Risk 5A — Concurrent Token Collisions:**  
   Online bookings derive `tokenNo` from `sliceRangesIntoSlots` (`slots/service.ts`), while walk-in overflow computes `maxToken + 1` via `findMany` (`queue/service.ts:856`). Neither acquires a row lock (`SELECT ... FOR UPDATE`) on `doctor_days`, and `appointments` has no `UNIQUE (doctor_id, visit_date, token_no)` constraint. Concurrent bookings/walk-ins or mid-day schedule changes can collide.  
   **Fix:** Add `next_token_no` to `doctor_days`, enforce atomic row-locked allocation (`allocateNextToken`), and add partial/unique index on `(doctor_id, visit_date, token_no)`.

2. **Risk 5B — Non-Transactional Notifications & Duplicate Webhooks:**  
   `createAndEnqueueBookingNotifications()` executes outside `runBookingTx()`. Process crashes between commit and notification insert drop confirmations/reminders silently. Webhooks update `notifications` directly without checking an idempotent `webhook_events` inbox, and permanently failed jobs stay in BullMQ failed sets without an explicit `clinicq-dlq` queue.  
   **Fix:** Introduce `notification_outbox` (inserted inside the same Prisma transaction), `webhook_events` deduplication, and `clinicq-dlq`.

3. **Risk 5C — Partial Redis Outage Coverage:**  
   Booking and slot reads fail open cleanly, **but** `requestPatientOtp` and `verifyPatientOtp` reject requests with `503` when Redis is down. Rate limiting uses fixed windows (`INCR`), and WebSockets have no snapshot/sequence sync (`eventSeq`) on reconnect.  
   **Fix:** Add `otp_challenges` PostgreSQL fallback, sliding-window rate limiting, and `event_seq` + snapshot sync.

4. **Risk 5D — Wait-Time Pause Blindness & Uncalibrated Predictions:**  
   `computeQueueMetricsForDay` omits active doctor pause/delay durations (`doctor_days.queueStatus === 'paused'`) and never stores `predicted_wait_min` / `predicted_wait_max` / `actual_wait_minutes` for MAE or interval coverage evaluation.  
   **Fix:** Incorporate remaining delay into `estimateWaitTime`, add EMA + quantile calibration option, and record actual vs predicted wait times on check-in and consultation start.

5. **Risk 5E — Informal Queue Ordering:**  
   Only `tokenNo ASC` exists today; late arrivals, grace periods, and manual staff priority adjustments lack explicit policy rules and event timelines (`queue_events`).

---

## 3. Phased Execution Roadmap

### Phase 1 — Critical Correctness & Reliability (Immediate Implementation)

- **Atomic Token Counter & DB Constraint:** Row-locked `doctor_days.next_token_no` allocation shared across online bookings, reschedules, and walk-ins + `UNIQUE (doctor_id, visit_date, token_no)` index + 25-thread concurrent multi-slot token test.
- **Transactional Outbox, DLQ & Webhook Inbox:** `notification_outbox` written atomically inside booking/queue TXs; `clinicq-dlq` dead-letter queue + retry endpoints; `webhook_events` deduplication + duplicate webhook test.
- **Redis Outage Source-of-Truth Fallbacks:** PostgreSQL `otp_challenges` fallback for OTP during Redis downtime + sliding-window rate limiter.
- **Wait-Time Calibration & Pause Awareness:** Include active pause delay in wait estimate; add EMA + quantile calibration; persist predicted/actual wait times and expose MAE & interval coverage metrics; add property-based bounds tests.
- **Queue Fairness, Event Timeline & WS Snapshot Recovery:** Add `queue_events`, `doctor_days.event_seq`, Socket.io `sync:snapshot` recovery, configurable `gracePeriodMinutes`, and authorized/audited manual priority overrides.

### Phase 2 — High-Value Product Capabilities (Prioritized Implementation)

- **QR Appointment Passes & QR Check-In (`FR-38`, `FR-39`, `FR-40`):** HMAC-signed QR token + short reference code (`CQ-XXXXXX`) + UI QR pass + staff instant check-in scanner/input.
- **Clinic Services & Duration/Buffer Config (`FR-23`, `FR-24`, `FR-25`):** `clinic_services` table + public/admin management.
- **Waitlist & Automatic Cancelled-Slot Offers (`FR-34`, `FR-35`, `FR-36`, `FR-37`):** `appointment_waitlist` FIFO queue, auto-offer with 15m TTL on cancellation, 1-click accept, and expiry tests.
- **Patient Notification Centre & Preferences (`FR-21`, `FR-62`, `FR-63`, `FR-64`):** In-app patient notification feed + quiet-hours & opt-in preference settings.
- **Clinic Performance & Prediction Accuracy Dashboard (`FR-67`, `FR-69`, `FR-70`, `FR-72`, `FR-73`):** Admin analytics API & dashboard with peak-hour distribution, no-show rate, wait-time MAE/coverage, utilization, and CSV export.
- **Active Session Management & Login History (`FR-75`, `FR-76`):** `user_sessions` DB tracking + revoke individual/all sessions UI.

### Phase 3 — Advanced Capabilities & Backlog

- **Implemented in Phase 3 Core:**
  - Multilingual waiting-room Web Speech voice announcements (`FR-46`).
  - Patient post-visit feedback & ratings (`patient_feedback`).
  - Tamper-evident `audit_logs` hash chain (`previous_hash`, `entry_hash`).
  - System Health Dashboard (`GET /admin/system-health`, `system_health_events`) + automated `pg_dump`/restore verification script (`scripts/verify-backup-restore.mjs`).
- **Documented Backlog (Deferred Beyond Current Scope / Incremental Sprints):**
  - `FR-26/27/28`: Schedule draft versioning (`schedule_versions`) & automatic substitute doctor bulk reassignment.
  - `FR-29/77`: Email staff invitation onboarding (`staff_invitations`) & fine-grained ABAC permission matrix.
  - `FR-30/32/33`: Family/dependant sub-profiles, favourite clinics, and ML-backed slot recommendations.
  - `FR-56/57/58/59`: Reception shift handover logs, staff checklists, bulk closure wizard, and multi-tier leave approvals.
  - `FR-74`: Opt-in cross-clinic anonymized benchmarking & OpenTelemetry external collector export.
