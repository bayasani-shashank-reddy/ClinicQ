# Part 4 — Implementation Details, Audit Summary, Testing & Conclusion

## 26. Core Algorithms & Engineering Implementations

1. **Fairness-Aware Queue Selection (`packages/shared/src/utils/fairness.ts`):** Deterministically prioritizes `in_consultation`, then evaluates checked-in candidates under the configured `DoctorDay.fairnessPolicy` (`scheduled_first`, `check_in_order`, or `walk_in_interleave` preventing indefinite walk-in starvation while respecting urgent `queuePriority` overrides and grace periods).
2. **Bounded Dynamic Wait Estimator (`apps/api/src/utils/waitTime.ts`):** Computes `[minMinutes, maxMinutes]` using the trimmed median and interquartile spread of the doctor's last 20 completed consultations (`consultStartedAt` to `consultEndedAt`), subtracting elapsed time of the current consultation and adding remaining break countdown when `queueStatus === 'paused'`.
3. **O(1) Dual-Bucket Sliding Rate Limiter (`apps/api/src/middleware/rateLimit.ts`):** Eliminates `ZRANGE`/`ZCARD` memory churn under spikes by interpolating current and previous fixed buckets in constant time via Redis pipeline, failing gracefully to bounded memory cleanup when Redis is offline.
4. **Atomic Token Allocation & Serializable Retry (`tokenAllocator.ts`, `dbRetry.ts`):** Uses `INSERT INTO doctor_days ... ON CONFLICT DO UPDATE SET next_token_no = GREATEST(...) + 1` paired with PostgreSQL `P2034` / `40001` backoff retries, guaranteeing zero token collisions across online booking, walk-ins, and substitute reassignments.
5. **Smart Slot Recommendation (`apps/api/src/modules/slots/service.ts`):** Evaluates unbooked future slots on the doctor's day grid, flagging both the earliest open slot (`Next earliest opening`) and the lowest-congestion slot with adjacent open neighbors (`Lower queue congestion`) for the frontend `Best` badge (`FR-33`).

---

## 27. Multi-Persona UI/UX Workflows

- **Mobile Patient PWA (`375px`):** OTP Login & DPDP Consent -> Clinic & Doctor Selector -> DateStrip + Period-Grouped `SlotGrid` (with `Best` badge & Waitlist button) -> Confirmation Sheet + `QrPassCard` (`qrcode` SVG/PNG download + Print) -> Live Socket.io Token Tracker + Room Label -> Post-Visit Rating, Data Export & Deletion.
- **Staff Queue Desk (`QueueBoard.tsx`):** QR Check-In modal (`jsQR` live camera, QR image upload, `CQ-` reference lookup), Walk-In Intake, Priority Override (`canOverrideQueue` checked), Delay Pause Banner, Room Label assignment, and Receptionist Shift Handover Drawer.
- **Admin & Platform Control:** Doctor/Room Editor, Weekly Schedule Editor (Save Draft / Publish Draft), Leave Calendar (Doctor self-request, Admin approve/reject, Substitute Reassignment, Bulk Closure), Clinic Settings + Staff Granular Permissions, Clinic Analytics + CSV Export, Clinic System Health, and Cross-Clinic Platform Operations Portal (`/system-admin`).
- **Waiting Room TV (`/board/:clinicSlug`):** Zero-PII high-contrast dark board displaying doctor names, consultation room labels (`Room 101`, `Room 102`, `Room 103`), active `nowServingToken`, pause alerts, and multilingual Web Speech announcements.

---

## 28–29. Codebase Audit Summary & Executed Remediation

| Module / Area                                          | Pre-Audit Gap                                               | Remediation Implemented                                                                                                                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **QR Check-In (`FR-40`–`FR-43`)**                      | Non-expiring static payload / limited error codes           | Expiring HMAC-SHA256 `v2` pass, real QR PNG download, live `jsQR` camera + image upload + `/appointments/lookup`, explicit `403 WRONG_CLINIC`, `410 QR_EXPIRED`, `409 ALREADY_CHECKED_IN`       |
| **WhatsApp OTP (`FR-01`)**                             | Risk of unconfigured mock/log exposure                      | `createOtpProvider()`, Meta WhatsApp Cloud v21 OTP button template + strict ID validation + MSG91 fallback, production mock block, `OTP_RESEND_COOLDOWN`, dedicated `OTP_SECRET`                |
| **Platform Role (`FR-83`)**                            | Missing `system_admin` role & platform endpoints            | Added `system_admin` to Prisma `Role` enum, seed `sysadmin@clinicq.in`, `/admin/platform/*` APIs (403 for clinic admin), and `SystemAdminPage.tsx` (`/system-admin`)                            |
| **Granular Permissions (`FR-77`)**                     | Binary role checks only                                     | Added `User.permissions` JSONB, `requirePermission()` middleware across queue override / CSV export / services / doctor reassign / staff CRUD, plus checkboxes in `ClinicSettingsPage.tsx`      |
| **Operations Depth (`FR-26, 28, 33, 47, 56, 58, 59`)** | Partial or documented backlog                               | Implemented schedule draft/publish, atomic substitute reassignment, smart slot recommendation, consultation rooms, receptionist shift handovers, bulk closures, and leave request/approval flow |
| **DPDP Scrubbing (`FR-80`)**                           | Dependent free-text fields retained after `DELETE /auth/me` | Extended `deleteMyPatientData` TX to clear `appointments.adminNote`, `patientFeedback.comment`, and `notificationOutbox.payload` while preserving anonymized aggregates                         |
| **k6 Warmup (`NFR`)**                                  | Startup connection-refused noise during 200-VU ramp         | Updated `run-k6.ts` to probe `/ready` + run 3 warmup requests before k6 container start + added `http_req_failed: ['rate<0.01']` gate                                                           |

---

## 30–34. Verification & Evaluation Matrix

> Exact latest post-edit outputs are verified on the live repository during final build/test validation (`Section I` of the final report).

| Verification Suite                   | Scope Covered                                                                                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Code Quality Gates**               | `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` across `@clinicq/shared`, `@clinicq/api`, and `@clinicq/web`                                                                                             |
| **Unit, Property & Failure Suites**  | Vitest tests for env validation, slot slicing, fairness properties, state transitions, MAE wait time, Redis recovery, WhatsApp/MSG91 fallback, worker restart                                                             |
| **Integration & Concurrency Suites** | Auth/CSRF/OTP, 50-VU booking race (`one_booking_per_slot`), atomic token allocation, two-instance Socket.io fanout, outbox/DLQ, webhooks, waitlist/QR, analytics CSV, Phase 5 RBAC/reassignment/handover/rooms/DPDP scrub |
| **Web Component Tests**              | `@clinicq/web` Vitest UI tests (`ConfirmSheet`, `SlotGrid` + `Best` recommendation badge, `Enhancements`)                                                                                                                 |
| **Playwright Two-Window E2E**        | Full multi-browser patient 1/2 contention + QR Check-In + Waitlist + Receptionist Check-In/Handover + Doctor Call-Next/Complete + Waiting Room Room-Label + Admin + `system_admin`                                        |
| **k6 Load & Lighthouse Audits**      | 200-VU slot browsing + 50-VU concurrent booking race via Docker `grafana/k6:latest`; Mobile Lighthouse audit via `tests/e2e/run-audit.mjs`                                                                                |
| **Backup & Restore DR Drill**        | `scripts/verify-backup-restore.mjs` (`pg_dump` -> isolated restore schema -> row/index checksum verification -> `system_health_events` log)                                                                               |

---

## 35. Risks & Limitations

1. External Meta WhatsApp Cloud API delivery to physical mobile devices requires live credentials (`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`) and an approved `clinicq_otp` template in Meta Business Manager; local verification without Meta keys exercises the real HTTP payload formatter using `vi.stubGlobal('fetch', ...)` and `MESSAGING_PROVIDER=mock`.
2. Automated local database, Redis, Playwright E2E, k6, and pg_dump drills require running PostgreSQL 16 and Redis 7 containers (`docker compose up -d postgres redis`).

---

## 36. Future Scope (Documented V2 Backlog)

- **FR-30:** Dependent/family member multi-patient booking profiles linked to a primary mobile account.
- **FR-32:** Configurable advance booking lead-window limits and preferred-doctor bookmarks.
- **FR-57:** Hierarchical multi-branch clinic organization switching for enterprise chains.
- **FR-74:** Opt-in anonymized cross-clinic latency and no-show quartile benchmarking.
- Native Capacitor Android/iOS wrapper distribution leveraging existing Vite PWA capabilities.

---

## 37. Conclusion

ClinicQ fulfills the objectives of **LG 03 – HealthTech: Clinic Queue and Appointment Platform** cleanly within non-EMR healthcare boundaries. The platform combines database-enforced booking correctness, expiring signed `v2` QR check-ins, Meta WhatsApp Cloud OTP delivery architecture, Socket.io real-time queue orchestration, multi-role RBAC + fine-grained capability flags, DPDP Act compliance, and an end-to-end automated test & performance verification harness suitable for academic Software Engineering submission and live clinic deployment.
