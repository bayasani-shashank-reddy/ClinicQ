# ClinicQ — Chapter 3 Academic Report Figure Captions and Descriptions (Figures 3.1 – 3.12)

These publication-ready Chapter 3 figure titles and descriptions correspond 1-to-1 to the 12 implemented UML and database design diagrams in `docs/academic/diagrams/`.

---

## Figure 3.1: Use Case Diagram of the ClinicQ Platform

**Source:** [01_use_case_diagram.puml](./01_use_case_diagram.puml) · [PNG](./01_use_case_diagram.png) · [SVG](./01_use_case_diagram.svg)

**Description:**

Figure 3.1 illustrates the Use Case Diagram of the ClinicQ – HealthTech: Clinic Queue and Appointment Platform. It represents the interactions between the non-EMR system boundary and its major actors, including Patient, Receptionist, Doctor, Clinic Admin, System Admin, and the secondary external Meta WhatsApp / MSG91 notification gateway.

The Patient can request and verify mobile OTPs (with an explicit `<<include>>` relationship for accepting DPDP privacy consent), browse clinics, doctors, and smart slot recommendations, book appointments and obtain QR passes (optionally extended via `<<extend>>` with a 120-second Redis soft slot hold), reschedule or cancel visits, join the waitlist and accept or decline offers, track live tokens and manage DPDP data export/deletion, and submit post-consultation ratings.

The Receptionist is responsible for scanning `v2` QR passes or looking up manual reference codes (`CQ-`) for check-in, registering walk-in patients, overriding queue priorities with mandatory reasons, logging shift handover notes, and pausing or resuming queues. The Doctor can view their own assigned queue, call the next patient, complete consultations or mark no-shows, pause or resume the queue, submit leave requests, update consultation room labels, and view clinic analytics. The Clinic Admin manages clinic profiles, services, and granular staff permissions, configures doctors and draft/published schedules, approves or rejects leave requests, applies bulk holiday closures, reassigns substitute doctors, and monitors clinic health, CSV exports, and dead-letter queue (DLQ) status. The System Admin monitors cross-clinic platform overview metrics, users, and system health, while Meta WhatsApp / MSG91 delivers OTPs and asynchronous patient notifications.

---

## Figure 3.2: Domain and Service Class Diagram of the ClinicQ Platform

**Source:** [02_class_diagram.puml](./02_class_diagram.puml) · [PNG](./02_class_diagram.png) · [SVG](./02_class_diagram.svg)

**Description:**

Figure 3.2 presents the UML Class Diagram detailing ClinicQ's persistent domain entities, enumerated state types, and application service classes as implemented in `schema.prisma`, `packages/shared`, and `apps/api/src/modules/`. Core multi-tenant entities include `Clinic`, `User` (spanning `Role` values `patient`, `doctor`, `receptionist`, `admin`, and `system_admin` alongside `permissions` JSON capability flags and DPDP consent/deletion attributes), `Doctor` (including `roomLabel` and `draftRanges`), `DoctorSchedule`, `ScheduleException` (with `approvalStatus`), `ClinicService`, `ShiftHandover`, `Appointment` (governed by `AppointmentStatus`), and `DoctorDay` (tracking `nowServingToken`, `nextTokenNo`, `eventSeq`, `fairnessPolicy`, and `gracePeriodMinutes`).

The diagram also captures service and utility abstractions (`AuthService`, `BookingService`, `QueueService`, `QrTokenService`, and `FairnessEngine`) together with their behavioral operations and dependency relationships—highlighting how `BookingService` delegates `v2` pass signing to `QrTokenService`, `QueueService` delegates deterministic priority/arrival ordering to `FairnessEngine` while updating `DoctorDay` counters, and `AuthService` administers OTP challenges and `UserSession` lifecycles.

---

## Figure 3.3: Sequence Diagram for Patient Registration and OTP Verification

**Source:** [03_sequence_otp_registration_verification.puml](./03_sequence_otp_registration_verification.puml) · [PNG](./03_sequence_otp_registration_verification.png) · [SVG](./03_sequence_otp_registration_verification.svg)

**Description:**

Figure 3.3 models the UML Sequence Diagram for passwordless patient registration, login, and DPDP consent onboarding via mobile OTP (`apps/api/src/modules/auth/service.ts` and `OtpLogin.tsx`). In Step 1, submitting a phone number triggers Indian E.164 normalization and IP/phone rate limiting, followed by an `otp_cooldown:{phone}` TTL check in Redis (returning `429 OTP_RESEND_COOLDOWN` when active) and a staff-phone enumeration check (returning a generic 200 shape without issuing OTPs for staff numbers). For eligible numbers, the service generates a cryptographic 6-digit OTP via `crypto.randomInt`, computes an `HMAC-SHA256` hash keyed by `OTP_SECRET`, stores the challenge in both PostgreSQL (`otp_challenges`) and Redis, and dispatches the code through BullMQ and Meta WhatsApp Cloud / MSG91 / Mock providers.

In Step 2, verification retrieves the stored challenge (falling back seamlessly to PostgreSQL if Redis cache is absent), atomically increments `attempts`, compares hashes with `crypto.timingSafeEqual`, and rejects mismatches or exhausted retries (`401 INVALID_OTP`, `429 OTP_MAX_ATTEMPTS`). For first-time patients missing a name or `consentAccepted: true`, the backend preserves the OTP challenge and returns `422 ONBOARDING_REQUIRED` so the user can enter their name, accept DPDP privacy consent, create their `User` record, and receive a short-lived JWT access token paired with a single-use `HttpOnly` refresh cookie synced to `user_sessions`.

---

## Figure 3.4: Sequence Diagram for Concurrent-Safe Appointment Booking

**Source:** [04_sequence_appointment_booking.puml](./04_sequence_appointment_booking.puml) · [PNG](./04_sequence_appointment_booking.png) · [SVG](./04_sequence_appointment_booking.svg)

**Description:**

Figure 3.4 illustrates the UML Sequence Diagram governing concurrent-safe online slot booking (`apps/api/src/modules/appointments/service.ts`). First, `SlotPickerPage` invokes `POST /slots/hold` to validate schedule eligibility and acquire an atomic `NX` 120-second Redis hold key (`hold:{doctorId}:{slotStart}`), returning `409 SLOT_HELD` if another user holds the slot or continuing gracefully in degraded mode if Redis is unreachable.

Upon booking confirmation, the client sends `POST /appointments` with a per-attempt `Idempotency-Key` header. If `(patientId, idempotencyKey)` already exists, the existing appointment is returned immediately (`200 idempotentReplay: true`). Otherwise, `runBookingTx` executes inside a `withSerializableRetry` PostgreSQL transaction to validate active doctor and service records, recompute server-side schedule slots, check for competing bookings or active waitlist offers (`409 SLOT_TAKEN` on collision, backed by the partial unique index `one_booking_per_slot`), lock and increment `doctor_days.next_token_no` via `allocateNextToken()`, persist `Appointment`, `queue_events`, and transactional `notification_outbox` records, release the Redis hold, enqueue BullMQ reminders, and broadcast Socket.io `queue:updated` and `board:updated` messages.

---

## Figure 3.5: Sequence Diagram for QR Scanning and Receptionist Check-In

**Source:** [05_sequence_qr_checkin.puml](./05_sequence_qr_checkin.puml) · [PNG](./05_sequence_qr_checkin.png) · [SVG](./05_sequence_qr_checkin.svg)

**Description:**

Figure 3.5 traces the UML Sequence Diagram for patient QR verification and receptionist desk check-in (`QrCheckInDialog.tsx`, `qr.ts`, and `queue/service.ts`). Receptionists can capture an expiring `v2` QR code via live webcam scanning or PNG image upload decoded client-side with `jsQR`, or perform a tenant-scoped manual lookup by `CQ-` reference code (`GET /appointments/lookup?ref=...`) before confirming `POST /queue/check-in-by-code`.

When a `v2.` token is submitted, `verifyQrPassToken()` parses `<appointmentId>.<refCode>.<expiresAtUnix>.<sig>` and validates the `HMAC-SHA256` signature via constant-time `crypto.timingSafeEqual`, returning `401 INVALID_QR_TOKEN` on tampering, `410 QR_EXPIRED` when past expiration, and `403 WRONG_CLINIC` if the appointment belongs to another clinic tenant. For valid clinic appointments, `checkInAppointment()` runs inside a transaction that enforces `canTransition(status, 'checked_in')` (rejecting duplicate scans with `409 ALREADY_CHECKED_IN`), checks grace-period lateness, calculates wait estimates, updates `status` and `checkedInAt`, appends hash-chained audit and queue events, and broadcasts real-time updates across staff, patient, and TV displays.

---

## Figure 3.6: Sequence Diagram for Doctor Consultation Progression

**Source:** [06_sequence_doctor_consultation.puml](./06_sequence_doctor_consultation.puml) · [PNG](./06_sequence_doctor_consultation.png) · [SVG](./06_sequence_doctor_consultation.svg)

**Description:**

Figure 3.6 shows the two-phase UML Sequence Diagram for doctor consultation execution in `QueueBoard.tsx` and `apps/api/src/modules/queue/service.ts`. In Step 1 ("Call Next Checked-In Patient"), `POST /queue/doctor/:id/call-next` runs within a PostgreSQL `Serializable` transaction that confirms clinic and doctor ownership (`doctor.userId === actorUserId`, returning `403 FORBIDDEN` otherwise), verifies the queue is not paused (`409 QUEUE_PAUSED`) and no consultation is currently active (`409 CONSULTATION_IN_PROGRESS`), retrieves all `checked_in` candidates, and invokes `selectNextPatient(candidates, fairnessPolicy)`. The selected appointment is transitioned to `in_consultation` with `consultStartedAt` and `actualWaitMinutes` recorded, `DoctorDay.nowServingToken` advances, queue/audit events are persisted, `broadcastDoctorDayUpdate()` pushes Socket.io `token:updated` and `board:updated` notifications (including `roomLabel`), and `turn_near` alerts trigger for patients with two or fewer patients ahead.

In Step 2 ("Complete Consultation"), clicking Complete triggers `POST /queue/:appointmentId/complete`, which verifies doctor ownership and `canTransition(status, 'completed')`, records `consultEndedAt`, appends timeline and audit entries, and emits the final `completed` status to the patient tracker and clinic dashboard.

---

## Figure 3.7: Activity Diagram for Appointment Booking Workflow

**Source:** [07_activity_appointment_booking.puml](./07_activity_appointment_booking.puml) · [PNG](./07_activity_appointment_booking.png) · [SVG](./07_activity_appointment_booking.svg)

**Description:**

Figure 3.7 illustrates the swimlane Activity Diagram for the patient appointment booking lifecycle across the Patient Portal (React PWA), Slots & Booking API, and PostgreSQL (Serializable Transaction) partitions. The workflow begins when the patient browses clinics (`GET /clinics`), chooses a clinic, doctor, optional consultation service, and visit date, and retrieves computed availability with smart slot recommendations (`recommended: true`).

If an available slot is selected, the UI attempts an optional 120-second Redis soft hold (`POST /slots/hold`) and submits `POST /appointments` with a unique `Idempotency-Key` header. The backend checks for idempotent replays before entering a PostgreSQL `Serializable` transaction to verify doctor/service eligibility, confirm no overlapping active booking or waitlist offer exists, allocate a monotonic daily token via `allocateNextToken()`, generate a short reference code (`CQ-...`), and persist `Appointment`, `queue_events`, and `notification_outbox` records atomically. On a `409 SLOT_TAKEN` conflict, the UI refreshes the slot grid safely; upon success, it releases the hold, dispatches reminders, broadcasts live updates, and renders the signed `QrPassCard`. Alternatively, when desired slots are unavailable, the patient can join the FIFO waitlist (`POST /waitlist`) to receive timed cancellation offers.

---

## Figure 3.8: Activity Diagram for Patient Check-In and Queue Processing

**Source:** [08_activity_checkin_and_queue_processing.puml](./08_activity_checkin_and_queue_processing.puml) · [PNG](./08_activity_checkin_and_queue_processing.png) · [SVG](./08_activity_checkin_and_queue_processing.svg)

**Description:**

Figure 3.8 shows the swimlane Activity Diagram covering reception desk check-in and in-clinic queue progression across the Receptionist Desk, Backend Queue Engine, and Doctor Workstation. At reception, staff open `QrCheckInDialog` and either scan/upload a QR image decoded locally via `jsQR` (`v2.<id>.<ref>.<exp>.<sig>`) or look up a manual `CQ-` reference code via `GET /appointments/lookup`, submitting `POST /queue/check-in-by-code`.

The backend verifies signature validity, token expiry, clinic ownership, and finite-state-machine eligibility (`canTransition(status, 'checked_in')`), rejecting invalid, expired, cross-clinic, or already checked-in passes. For valid arrivals, it evaluates `isArrivalPastGracePeriod()`, computes `[predictedWaitMin, Max]`, marks the visit `checked_in`, appends queue/audit logs, and emits real-time Socket.io events that play an arrival chime on staff dashboards. In the consultation loop, doctors may temporarily pause and resume the queue (broadcasting `delay_notice` alerts), call the next waiting patient via `selectNextPatient(candidates, fairnessPolicy)`, and conclude each visit as either `completed` or `no_show`.

---

## Figure 3.9: Entity-Relationship (ER) Diagram of the ClinicQ PostgreSQL Schema

**Source:** [09_er_diagram.puml](./09_er_diagram.puml) · [PNG](./09_er_diagram.png) · [SVG](./09_er_diagram.svg)

**Description:**

Figure 3.9 depicts the complete Crow's Foot Entity-Relationship Diagram of ClinicQ's 20 normalized PostgreSQL tables defined in `apps/api/prisma/schema.prisma`. Multi-tenant clinic isolation anchors on `clinics`, which owns one-to-many relationships with `users`, `doctors`, `clinic_services`, `appointments`, `appointment_waitlist`, `queue_events`, `notification_templates`, `patient_feedback`, `system_health_events`, tamper-evident hash-chained `audit_logs`, and `shift_handovers`.

Each `users` record links optionally (`1` to `0..1`) to a `doctors` profile and owns authentication sessions (`user_sessions`), patient bookings (`appointments`), waitlist entries (`appointment_waitlist`), feedback, and handover authorship; standalone tables `otp_challenges`, `notification_outbox`, and `webhook_events` support passwordless OTP security, reliable transactional notification queuing, and webhook deduplication (`UNIQUE (provider, event_key)`). Scheduling rules (`doctor_schedules`, `schedule_exceptions`) drive slot generation, while `appointments` enforces slot exclusivity via the PostgreSQL partial unique index `one_booking_per_slot` (`WHERE status <> 'cancelled'`) and daily sequential tokens via `(doctor_id, visit_date, token_no)` synchronized with composite primary-key counters in `doctor_days`.

---

## Figure 3.10: Component Diagram of the ClinicQ Monorepo Architecture

**Source:** [10_component_diagram.puml](./10_component_diagram.puml) · [PNG](./10_component_diagram.png) · [SVG](./10_component_diagram.svg)

**Description:**

Figure 3.10 depicts the UML Component Diagram of ClinicQ, illustrating the modular decomposition of the TypeScript monorepo across its presentation, shared domain, API backend, worker, and persistence layers. The frontend package (`apps/web`) comprises dedicated React 19 Vite PWA modules for patient booking and live tracking (`SlotGrid`, `QrPassCard`, `LiveToken`), the staff queue workstation (`QueueBoard`, `QrCheckInDialog`, `WalkInDialog`), clinic and platform administration (`DoctorsPage`, `ScheduleEditor`, `LeaveCalendar`, `ClinicSettingsPage`, `SystemAdminPage`), and the public waiting room display (`WaitingRoomScreen`), all communicating through a unified HTTP/Socket.io client (`lib/api.ts`, `lib/socket.ts`).

The shared workspace package (`packages/shared`) exposes Zod validation contracts, role/permission constants, and pure fairness and phone normalization utilities consumed consistently by both the browser client and the Express 5 API (`apps/api`). Inside the API server, authentication, RBAC, and capability-permission middleware guard five domain subsystems (`Auth & DPDP`, `Clinics/Doctors/Schedules/Slots`, `Appointments & Waitlist` with `QrTokenService`, `Queue/Walk-In/ShiftHandover`, and `Analytics/Feedback/SystemHealth`). Real-time queue broadcasts flow through the Socket.io gateway backed by a Redis Pub/Sub adapter, while asynchronous message delivery relies on BullMQ reminder and recovery workers writing through Meta WhatsApp Cloud API and MSG91 SMS providers.

---

## Figure 3.11: Deployment Diagram of the ClinicQ Runtime and Container Topology

**Source:** [11_deployment_diagram.puml](./11_deployment_diagram.puml) · [PNG](./11_deployment_diagram.png) · [SVG](./11_deployment_diagram.svg)

**Description:**

Figure 3.11 presents the UML Deployment Diagram representing the physical execution nodes, containers, persistent volumes, and communication protocols of the ClinicQ platform. End-user client devices (patient mobile browsers running the Vite PWA, clinic reception/doctor PCs, and waiting-room TV kiosks) retrieve static frontend assets from the web server and connect over HTTPS REST and WebSockets (`port 4000`) to the Node.js API server process (`apps/api/dist/server.js`).

A companion background worker process (`apps/api/dist/worker.js`) executes BullMQ notification dispatch, stalled outbox recovery, and automatic overdue no-show sweeps independently of HTTP request handling. Both Node.js processes connect over TCP (`port 5432` and `port 6379`) to the Docker Engine host defined in `docker-compose.yml`, which manages the `clinicq-postgres` (`postgres:16-alpine`) container backed by the `clinicq_pgdata` volume and the `clinicq-redis` (`redis:7-alpine` with AOF persistence and `noeviction`) container backed by the `clinicq_redisdata` volume. Outbound notification traffic connects over HTTPS to the external Meta WhatsApp Cloud API (v21.0) and MSG91 SMS fallback gateways.

---

## Figure 3.12: UML Timing Diagram of Appointment and Queue Status Transitions Over Time

**Source:** [12_timing_diagram.puml](./12_timing_diagram.puml) · [PNG](./12_timing_diagram.png) · [SVG](./12_timing_diagram.svg)

**Description:**

Figure 3.12 presents a UML Timing Diagram illustrating the synchronized temporal state transitions across four runtime lifelines—`Appointment Status`, `DoctorDay.queueStatus`, `DoctorDay.nowServingToken`, and `NotificationOutbox`—across a 100-minute clinic visit timeline. Starting at `t = 0` with the doctor queue `open` and `nowServingToken` at `Token 4`, a patient confirms an online appointment at `t = 10`, moving the appointment to `booked` (Token 5) and creating `pending` confirmation and scheduled reminder entries in `NotificationOutbox`, which transition to `sent` at `t = 22` after BullMQ/WhatsApp dispatch.

At `t = 60`, QR scanning at reception transitions the appointment to `checked_in` within the 15-minute `gracePeriodMinutes` window, entering the highlighted waiting window `[60..75]`. At `t = 65`, the doctor initiates a 10-minute pause (`DoctorDay.queueStatus = paused` with a `delayNote`), prompting an immediate `delay_notice` outbox dispatch. At `t = 75`, the queue resumes (`open`), the doctor calls Token 5 into `in_consultation`, advancing `nowServingToken` to `Token 5`, and at `t = 88`, finishing the consultation sets `Appointment` to `completed` with `consultEndedAt` persisted.
