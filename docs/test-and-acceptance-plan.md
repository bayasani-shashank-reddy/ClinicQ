# ClinicQ — Test and Acceptance Plan

All automated tests execute against **real Docker PostgreSQL 16 and Redis 7** (no in-memory database mocks) and must produce reproducible, verifiable outputs.

---

## 1. Test Coverage Matrix (20 Required Testing Tracks)

|   #    | Testing Requirement                               | Suite / Command                                                                      | What It Verifies                                                                                                                                                                                                         |
| :----: | :------------------------------------------------ | :----------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1**  | **Unit tests**                                    | `apps/api/tests/unit/*.test.ts`, `apps/web/src/tests/*.test.tsx`                     | Slot range generation, transition FSM (`canTransition`), wait-time range/EMA/MAE formulas, queue fairness policy, Zod schemas, frontend UI components.                                                                   |
| **2**  | **API integration tests**                         | `apps/api/tests/integration/*.test.ts`                                               | Supertest end-to-end HTTP contracts across Auth, Slots, Appointments, Queue, Doctors, Schedules, Waitlist, Services, Analytics, Notifications, Sessions.                                                                 |
| **3**  | **Database transaction tests**                    | `booking.test.ts`, `token-allocation.test.ts`                                        | Rollbacks on constraint failure (`23505`), outbox atomicity inside booking TX, atomic reschedule frees + rebooks in 1 TX, bounded serializable retry.                                                                    |
| **4**  | **50 concurrent bookings (same slot)**            | `apps/api/tests/concurrency/booking-50.test.ts`                                      | 50 simultaneous `POST /appointments` on the same slot yield **1 HTTP 201**, **49 HTTP 409 `SLOT_TAKEN`**, 1 DB row.                                                                                                      |
| **5**  | **Concurrent token allocation (different slots)** | `apps/api/tests/concurrency/token-allocation.test.ts`                                | 25 simultaneous `POST /appointments` + walk-ins on **different slots** for the same `(doctor, visitDate)` yield 25 strictly unique sequential tokens (`1..25`).                                                          |
| **6**  | **Duplicate webhook tests**                       | `apps/api/tests/integration/webhooks.test.ts`                                        | Meta WhatsApp & MSG91 webhook retries with identical `eventKey` deduplicate via `webhook_events` (`deduplicated: true`) without duplicate state mutations.                                                               |
| **7**  | **Notification worker restart tests**             | `apps/api/tests/failure/worker-restart.test.ts`                                      | Deterministic BullMQ `jobId` prevents duplicate deliveries across worker shutdown/restart cycles.                                                                                                                        |
| **8**  | **Redis outage and recovery tests**               | `apps/api/tests/failure/redis-recovery.test.ts`, `booking.test.ts`, `auth.test.ts`   | OTP fallback to Postgres `otp_challenges`, slot holds/reads/booking fail-open, rate limiter fail-open, outbox recovery on Redis restore.                                                                                 |
| **9**  | **WhatsApp failure & SMS fallback tests**         | `apps/api/tests/failure/whatsapp-fallback.test.ts`                                   | Exhausted primary WhatsApp retries trigger MSG91 SMS fallback, circuit-breaker open tracking, and `clinicq-dlq` dead-lettering when both fail.                                                                           |
| **10** | **Tenant-isolation security tests**               | `clinicSetup.test.ts`, `queue.test.ts`, `analytics.test.ts`                          | Wrong-clinic admins/doctors/receptionists get `403/404`; patients blocked from staff routes (`403`); TV board emits zero PII.                                                                                            |
| **11** | **Queue-state transition tests**                  | `transitions.test.ts`, `queue-fairness.test.ts`                                      | Legal vs illegal FSM transitions, grace-period/late-arrival fairness, authorized manual overrides, and `queue_events` audit timeline.                                                                                    |
| **12** | **Wait-time calculation tests**                   | `waitTime.test.ts`                                                                   | No double-counting of active consult, cancelled/no-show exclusion, active pause delay inclusion, EMA weighting, quantile bounds, MAE/coverage metrics.                                                                   |
| **13** | **Waitlist expiry tests**                         | `apps/api/tests/integration/waitlist.test.ts`                                        | Cancelled slot triggers 15-min FIFO offer; valid accept converts to booking; expired offer returns `410 OFFER_EXPIRED` and offers next waiter.                                                                           |
| **14** | **WebSocket reconnection tests**                  | `apps/api/tests/realtime/socket-two-instances.test.ts`                               | Cross-instance Redis Pub/Sub broadcast, monotonic `eventSeq` replay protection, and `sync:snapshot` state resync on reconnect.                                                                                           |
| **15** | **Multi-doctor E2E tests**                        | `tests/e2e/clinic-flow.spec.ts`                                                      | Playwright 3+ context E2E (`375px` mobile + `1280px` desktop) covering 2-patient 409 race, QR pass, Reception check-in, Doctor call-next, TV board zero-PII, Admin screens.                                              |
| **16** | **Property-based tests**                          | `apps/api/tests/unit/properties.test.ts`                                             | Randomized invariant tests across 200+ inputs verifying wait-time monotonicity, `min <= max`, non-overlapping slot partitions, and state-machine cycle freedom.                                                          |
| **17** | **Accessibility tests**                           | `tests/e2e/run-audit.mjs` (Lighthouse)                                               | Mobile Lighthouse audit asserting **Accessibility = 100/100**, WCAG AA contrast, semantic landmarks, and focus visibility.                                                                                               |
| **18** | **Load tests**                                    | `tests/load/k6-booking.js` (`pnpm --filter @clinicq/api exec tsx scripts/run-k6.ts`) | 200 constant browsing VUs + 50 booking race VUs verifying `p(95) < 500 ms` on slot browsing and 100% check pass rate.                                                                                                    |
| **19** | **Backup restoration tests**                      | `node scripts/verify-backup-restore.mjs`                                             | Runs `pg_dump` from live container, restores into isolated scratch schema/DB, asserts table counts and unique indexes (`one_booking_per_slot`, `one_token_per_doctor_day`), logs verification to `system_health_events`. |
| **20** | **Security and dependency scans**                 | `pnpm audit --prod` + `pnpm lint` + `pnpm format:check`                              | Static ESLint security rules, strict TS `--noEmit`, dependency vulnerability check, HMAC signature & tamper-evident audit hash chain tests.                                                                              |

---

## 2. Standard Verification Pipeline

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @clinicq/api test
pnpm --filter @clinicq/web test
node tests/e2e/run-audit.mjs
node scripts/verify-backup-restore.mjs
```
