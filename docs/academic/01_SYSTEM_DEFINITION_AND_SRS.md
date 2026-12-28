# Part 1 — System Definition, Feasibility, Process Model & Software Requirements Specification (SRS)

## 1. Abstract

Outpatient clinics in India suffer from unpredictable waiting times, overcrowded reception areas, manual paper registers, and lack of transparent communication regarding consultation delays. **ClinicQ** (_HealthTech: Clinic Queue and Appointment Platform_) is a production-oriented, multi-tenant outpatient clinic scheduling and real-time token orchestration platform built cleanly within a strict **non-EMR (non-clinical)** boundary.

Patients authenticate passwordlessly via Indian E.164 mobile OTP delivered through Meta WhatsApp Cloud API (with MSG91 SMS fallback), browse real-time doctor slot availability with smart low-congestion recommendations, receive tamper-proof HMAC-SHA256 `v2` QR appointment passes, join automated waiting lists when slots are full, and monitor live wait-time predictions updated via WebSockets (`Socket.io`) without refreshing their mobile browser.

Receptionists, doctors, clinic administrators, and platform administrators coordinate clinic operations through role-segmented dashboards supporting live webcam/image QR check-in, fairness-aware queue progression, substitute doctor reassignment, shift handover logging, granular capability permissions, analytics CSV exports, and DPDP-compliant personal data export and anonymization.

---

## 2. Problem Statement

Traditional outpatient clinics face four interconnected operational bottlenecks:

1. **Zero Visibility into Live OPD Progress:** Patients arrive 60–90 minutes early out of anxiety or arrive late because they have no real-time token counter or dynamic wait-time estimation, compounding waiting room congestion.
2. **Double-Booking & Concurrency Races:** Paper appointment books or naive SQL read-then-write schedulers allow overlapping bookings or duplicate token numbers during morning rush hours.
3. **Opaque Check-In & Verification:** Manual verbal check-ins at busy reception desks cause identity confusion, duplicate queue entries, and slow triage for returning or late-arriving patients.
4. **Delayed Operational Recovery:** When a doctor takes emergency leave, falls behind schedule, or shifts consultation rooms, clinics lack automated queue pause broadcasts, substitute doctor transfers, and multi-language patient alerts.

---

## 3. Objectives

1. Eliminate concurrent double-bookings mathematically using PostgreSQL partial unique constraints (`one_booking_per_slot`), atomic daily token sequences (`doctor_days`), and `Serializable` retry transactions.
2. Provide sub-second live queue propagation across patient mobile browsers, staff dashboards, and waiting-room TV boards using Socket.io rooms sequenced by monotonic `eventSeq` counters.
3. Deliver verifiable patient check-in passes using expiring HMAC-SHA256 `v2` QR codes verified exclusively on the backend against clinic ownership, replay, and appointment state transitions.
4. Provide passwordless Indian E.164 mobile OTP authentication via Meta WhatsApp Cloud API (with MSG91 fallback and circuit breakers), backed by timing-safe HMAC OTP hashes and single-use HTTP-only refresh token rotation.
5. Respect Indian Digital Personal Data Protection (DPDP) obligations via explicit onboarding consent, quiet-hours shifting, opt-out flags, data export (`GET /auth/me/export`), and full PII anonymization + dependent payload scrubbing (`DELETE /auth/me`).
6. Maintain clinic autonomy and multi-tenant isolation across five RBAC roles (`patient`, `doctor`, `receptionist`, `admin`, `system_admin`) reinforced by per-user capability permissions (`User.permissions`).

---

## 4. Existing System vs. Proposed System

| Dimension                      | Existing Paper / Legacy Desk System                          | Proposed ClinicQ Platform                                                                                 |
| ------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Booking & Concurrency**      | Manual ledger or unindexed DB form prone to double-booking   | Atomic slot generation + DB partial unique index `one_booking_per_slot` + `Idempotency-Key`               |
| **Token Tracking**             | Hand-written paper slips; verbal calling inside waiting room | Real-time Socket.io live token tracker + privacy-safe TV board (`#token` & room only)                     |
| **Wait Time Estimation**       | Arbitrary desk guesses ("wait ~30 mins")                     | Bounded dynamic MAE wait-time interval from rolling 20-visit consultation median + active pause countdown |
| **Check-In Security**          | Verbal name verification at crowded counter                  | Signed `v2` HMAC-SHA256 QR pass + live camera / image decode / manual `CQ-` lookup                        |
| **Authentication & Alerts**    | Manual phone calls or insecure plain-text logs               | E.164 WhatsApp/SMS OTP with hashed challenge, rate limits, & transactional outbox + DLQ                   |
| **Leave & Emergency Handling** | Ad-hoc phone cancellations                                   | Request/approve leave workflow, atomic substitute doctor reassignment, bulk closures                      |
| **Privacy & Auditability**     | Unprotected notebooks or plain delete losing integrity       | DPDP consent, data export, dependent scrubbing, and SHA-256 hash-chained `audit_logs`                     |

---

## 5. Feasibility Analysis

| Feasibility Dimension       | Assessment                                                                                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Technical Feasibility**   | Proven mature stack (TypeScript 5, Node.js, Express 5, React 19, PostgreSQL 16, Redis 7, Prisma 6, Socket.io 4, BullMQ 5). Automated CI/test harness verifies concurrency (50-VU booking race), crash recovery, and WebSocket multi-instance fanout locally via Docker.   |
| **Economic Feasibility**    | Built 100% on open-source software (PostgreSQL, Redis, React, Vite, Express) with zero per-seat SaaS license costs. Cloud runtime costs scale linearly; small clinics can self-host or run on a single low-cost VM + managed WhatsApp Cloud pay-per-conversation pricing. |
| **Operational Feasibility** | Designed for 375px mobile web (patients require no app-store download thanks to Vite PWA) and desktop/tablet browser (reception/doctors) in English, Hindi, and Telugu (`en`, `hi`, `te`), plus zero-login TV kiosk boards.                                               |

---

## 6. Software Engineering Process Model

ClinicQ follows an **Iterative & Incremental Agile Engineering Model** across five structured increments:

1. **Iteration 1 (Core MVP Scheduling & Live Queue):** Monorepo setup, Prisma core schema (`clinics`, `users`, `doctors`, `doctor_schedules`, `appointments`, `doctor_days`), OTP/staff auth, booking engine, reception/doctor queue board, waiting room TV board.
2. **Iteration 2 (Reliability, Outbox & Observability):** Transactional `notification_outbox` + BullMQ worker, webhook idempotency (`webhook_events`), SHA-256 hash-chained `audit_logs`, fairness engine, analytics heatmap + CSV export.
3. **Iteration 3 (Hardening & Cryptographic Security):** Expiring `v2` QR HMAC pass, live `jsQR` webcam + image upload scanner, Meta WhatsApp Cloud API + MSG91 providers, strict CSRF Origin check, fail-closed `user_sessions`, k6 & Playwright validation.
4. **Iteration 4 (Operational Depth & Governance):** `system_admin` cross-clinic portal, granular `User.permissions` (`FR-77`), atomic substitute reassignment (`FR-28`), room numbers (`FR-47`), shift handover log (`FR-56`), schedule draft/publish (`FR-26`), leave approval (`FR-59`), bulk closure (`FR-58`), smart slots (`FR-33`), and dependent DPDP PII scrubbing.
5. **Iteration 5 (Documentation & Verification Freeze):** Full regression suite, 200-VU k6 load benchmark, mobile Lighthouse UX audit, backup/restore DR verification, and academic SE documentation compilation.

---

## 7. Requirements Engineering & Stakeholder Analysis

| Stakeholder               | Primary Goals                                                                                                                         | Access Channels                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Patient**               | Discover clinics/doctors, pick low-wait slots, keep mobile QR pass, track live queue remotely, manage DPDP privacy                    | Mobile PWA Web (`375px` responsive), WhatsApp / SMS notifications          |
| **Receptionist**          | Fast QR/walk-in check-in, late-arrival/priority handling, shift handovers                                                             | Desktop / Tablet Web (`/staff/queue`)                                      |
| **Doctor**                | View assigned OPD queue, manage consultation room label, pause for breaks, call/complete patients, submit leave requests              | Desktop / Tablet Web (`/staff/queue`, `/admin/leaves`, `/staff/analytics`) |
| **Clinic Admin**          | Onboard doctors & staff, grant/revoke granular permissions, publish schedules, approve leave, reassign doctors, inspect clinic health | Desktop Web (`/admin/*`, `/staff/analytics`)                               |
| **Platform System Admin** | Monitor cross-clinic telemetry, registered clinics, staff rosters, and global outbox DLQ health                                       | Desktop Web (`/system-admin`, `/admin/system-health`)                      |

---

## 8. Hardware & Software Requirements

### Development / Reference Host

- **CPU / RAM:** Dual-core x86_64/ARM64 CPU (4+ cores recommended for Docker + k6 load tests), >= 8 GB RAM, >= 5 GB free disk.
- **Runtime Software:** Node.js >= 20 LTS, pnpm >= 9, PostgreSQL 16 (`clinicq-postgres`), Redis 7 (`clinicq-redis`), Docker Desktop (optional for k6 container & Compose).
- **Client Browser:** Modern Chrome, Edge, Firefox, or Safari (mobile iOS/Android supported for PWA & Web Camera QR scanning).

---

## 9. Functional Requirements Summary (`FR-01` to `FR-83`)

- **`FR-01` – `FR-17` (Core Booking & Queue MVP):** E.164 OTP auth, RBAC staff login, public clinic/doctor discovery, schedule slicing with exceptions, atomic online slot booking with `Idempotency-Key`, token allocation, reception QR/manual check-in, doctor call-next/complete/no-show, pause/resume with patient delay broadcast, walk-in interleaving, privacy-safe waiting room TV board, DPDP consent/export/delete.
- **`FR-18` – `FR-35` (Scheduling, Fairness & Waitlist Intelligence):** Consultation services (`FR-23`), slot soft holds (`FR-24`), draft/publish schedule validation (`FR-26`), atomic substitute doctor reassignment (`FR-28`), smart slot congestion recommendations (`FR-33`), automated waitlist FIFO offer/accept/decline (`FR-21`/`FR-22`).
- **`FR-36` – `FR-64` (Operational Depth & Governance):** Expiring `v2` HMAC QR generation/download/decode (`FR-40`–`FR-42`), live camera/image scanner (`FR-43`), fairness policies (`scheduled_first`, `check_in_order`, `walk_in_interleave`), room assignment display (`FR-47`), receptionist shift handovers (`FR-56`), bulk clinic closures (`FR-58`), doctor leave request & admin approval (`FR-59`).
- **`FR-65` – `FR-83` (Compliance, Analytics, Multi-Tenant & Platform Security):** Outbox pattern with DLQ recovery (`FR-66`), circuit-breaker WhatsApp/SMS fallback (`FR-67`), clinic onboarding & staff management (`FR-75`), granular capability permissions `User.permissions` (`FR-77`), clinic analytics + CSV export (`FR-78`–`FR-80`), SHA-256 hash-chained audit logs (`FR-81`), `system_admin` cross-clinic platform control (`FR-83`).
- **Explicitly Deferred Optional Backlog (Documented Non-Goals for V1):** `FR-30` (recurring appointment series), `FR-32` (configurable booking lead window), `FR-57` (multi-branch clinic chains), `FR-74` (automated WhatsApp quick-reply webhooks).

---

## 10. Non-Functional Requirements

| Category                                | Measurable Target & Verification Method                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Performance & Latency**               | `GET /doctors/:id/slots` `p(95) < 500ms` under 200 concurrent virtual users with `< 1%` HTTP error rate (`tests/load/k6-booking.js`).                         |
| **Correctness Under Contention**        | Zero double-bookings across 50 concurrent competing requests on a single slot; zero duplicate `(doctorId, visitDate, tokenNo)` values (`tests/concurrency/`). |
| **Availability & Graceful Degradation** | Core booking & OTP verification continue via PostgreSQL (`otp_challenges`, `user_sessions`) when Redis is temporarily disconnected (`tests/failure/`).        |
| **Real-Time Delivery**                  | Multi-instance Socket.io updates bridged via Redis adapter with monotonic `eventSeq` drop-protection (`tests/realtime/`).                                     |
| **Accessibility & Mobile UX**           | Mobile Lighthouse score targets >= 85 Performance, >= 95 Accessibility, 48px touch targets, ARIA live regions (`tests/e2e/run-audit.mjs`).                    |

---

## 11. Scope & Strict Non-EMR Boundaries

ClinicQ **strictly excludes**: clinical notes, SOAP records, medical diagnoses, prescriptions/e-Rx, laboratory reports, vitals tracking, symptom triage algorithms, payment gateways/invoicing, and video/audio teleconsultations. Free-text operational fields (`adminNote`, `delayNote`) are restricted to logistics (e.g., "Wheelchair assistance", "10m break") and excluded from public/waiting-room APIs.

---

## 12. Limitations, Assumptions & Constraints

- **External Messaging Dependency:** Live Meta WhatsApp Cloud API (`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`) and MSG91 (`MSG91_AUTH_KEY`) credentials are required for external handset delivery; in unconfigured local setups, `MESSAGING_PROVIDER=mock` logs sanitized template dispatches (`CLINICQ_E2E_MOCK_OTP=1` for automated testing).
- **Timezone Assumptions:** Clinics configure a canonical IANA timezone string (default `Asia/Kolkata`); all day rollovers and slot boundaries compute against that timezone.
- **No Financial / Medical Liability:** ClinicQ is a logistical scheduling and queue-flow tool, not a certified medical device or payment processor.
