# ClinicQ

**ClinicQ** is a full-stack clinic queue and slot booking platform built for small clinics in India (Hyderabad-first). Patients book doctor slots online with zero double-booking, receive a deterministic token number, and watch _"Now Serving"_ update in real time on their phone while waiting—or anywhere nearby. Receptionists and doctors run check-ins, walk-ins, consultations, and queue pauses with one tap.

> **Version 1 Scope:** Online slot booking, live token tracking, reception & doctor queue dashboards, WhatsApp/SMS reminders (with automatic SMS fallback and `STOP` opt-outs), waiting-room TV screen (tokens only), and wait-time range estimation. Intentionally excludes payments, tele-video, prescriptions, electronic medical records (EMR), and multi-branch management.

---

## Architecture

```mermaid
flowchart LR
  Patient["Patient Mobile PWA\n(React + Vite + Workbox)"]
  Staff["Staff & Admin Dashboard\n(React + TanStack Query)"]
  Board["Public Waiting Room TV\n(/board/:clinicSlug, tokens only)"]

  API["ClinicQ API\n(Express + Zod + Prisma + Socket.io)"]
  Worker["BullMQ Reminder Worker\n(worker.ts)"]
  Messaging["Messaging Provider\n(Mock / MSG91 SMS / WhatsApp Cloud)"]

  PG["MongoDB 7 Replica Set (rs0)\nPartial Unique Indexes ($in)\n21 Collections + AuditHead Chain"]
  Redis["Redis 7 (noeviction)\nOTP Store + Rate Limits +\nSocket.io Adapter + Queues"]

  Patient -->|"HTTPS + JWT + Socket.io"| API
  Staff -->|"HTTPS + JWT + Socket.io"| API
  Board -->|"Public Read + Socket.io"| API

  API -->|"Replica Set Transactions"| PG
  API -->|"Holds, OTP, Pub/Sub, Jobs"| Redis
  Redis -->|"Reminder & Avg Jobs"| Worker
  Worker -->|"Update Delivery Status"| PG
  Worker -->|"Send + SMS Fallback"| Messaging
```

### Core Engineering Guarantees

- **Zero Double-Booking at the Database Layer:** MongoDB partial unique index `one_booking_per_slot` on `appointments(doctor_id, slot_start)` listing all active statuses (`$in: ['booked', 'checked_in', 'in_consultation', 'completed', 'no_show']`) and unique `(patient_id, idempotency_key)` enforcement (`docs/mongodb-migration.md`). Booking regenerates schedule slots server-side in a MongoDB replica-set transaction with write-conflict retry (`withSerializableRetry`) and returns `409 SLOT_TAKEN` on contention.
- **Fail-Open Availability:** Optional Redis slot holds and sliding-window rate limiters degrade safely so bookings continue even if Redis is temporarily unavailable.
- **Timezone & Privacy Discipline:** All timestamps persist in UTC (BSON `Date`) and compute `visit_date` and display times in the clinic timezone (`Asia/Kolkata`). The public `/board/:clinicSlug` endpoint exposes token numbers only—never patient names or phone numbers. DPDP Act support includes explicit signup consent and `DELETE /auth/me` data anonymization + future booking cancellation.
- **Single-Source Queue & Real-Time Engine:** Every status move passes `canTransition(from, to)` (`booked -> checked_in -> in_consultation -> completed`, with allowed `no_show` / `cancelled` edges), commits to MongoDB before emitting `Socket.io` updates across API instances via `@socket.io/redis-adapter`, and appends a hash-chained `audit_logs` entry serialized via `audit_heads`.
- **Reliable Notifications:** `worker.ts` runs as a separate process using BullMQ with deterministic job IDs (`{appointmentId}__reminder-24h`, etc.), 5 exponential retries, automatic WhatsApp-to-SMS fallback, `X-Hub-Signature-256` webhook verification, and `STOP` opt-out enforcement.
- **Wait-Time Range Baseline Note:** Wait-time estimates compute `patients_ahead * avg_last_20_completed_consults + remaining_current_consult_time`, always presented as a conservative range (`"20 to 30 min"`). **Baseline note:** Seed data populates 20 synthetic historical completed consultations per doctor in [`prisma/seed.ts`](apps/api/prisma/seed.ts) so initial wait-time ranges behave realistically from day one until real clinic consultation durations accumulate and overwrite the rolling baseline via the nightly average job.

---

## Monorepo Layout

```text
.
├── apps/
│   ├── api/                 # Express API, Prisma schema & migrations, Socket.io, BullMQ worker, tests, k6/explain scripts
│   └── web/                 # React + Vite PWA, design system (/design), patient, staff, admin & waiting-room views
├── packages/
│   └── shared/              # Shared TypeScript types, Zod schemas, Indian phone normalizer, canTransition rules
├── tests/
│   └── e2e/                 # Playwright multi-window real-time E2E + screenshot capture + Lighthouse audit runner
├── Dockerfile               # Single multi-stage image supporting both API (server.js) and Worker (worker.js)
├── docker-compose.yml       # Local MongoDB 7 replica set (rs0) + Redis 7 (appendonly + noeviction)
└── .github/workflows/ci.yml # Lint, typecheck, Prisma db push + db:indexes, API/Web tests, Docker build
```

---

## Local Development Setup

### Prerequisites

- **Node.js** 22+ and **pnpm** 12 (`corepack enable`)
- **Docker** (for MongoDB 7 replica set `rs0` and Redis 7 via Docker Compose)

### 1. Start Infrastructure & Configure Environment

```bash
cp .env.example .env
docker compose up -d
```

### 2. Install Dependencies, Push Schema & Indexes, and Seed

```bash
pnpm install
pnpm --filter @clinicq/shared build
pnpm --filter @clinicq/api db:generate
pnpm --filter @clinicq/api db:migrate   # prisma db push + ensure/verify MongoDB indexes
pnpm --filter @clinicq/api db:seed
```

### 3. Run API, Notification Worker, and Web PWA

Open terminals (or use the root scripts):

```bash
pnpm dev:api      # API + Socket.io on http://localhost:4000 (Swagger UI at /docs)
pnpm dev:worker   # BullMQ reminder & nightly wait-average worker
pnpm dev:web      # Vite frontend PWA on http://localhost:5173
```

---

## Seed Credentials & URLs

- **Patient Web App:** `http://localhost:5173/book`
- **Design System Gallery:** `http://localhost:5173/design`
- **Staff Login:** `http://localhost:5173/staff/login`
- **Public Waiting Room Board:** `http://localhost:5173/board/deccan-care-banjara-hills`
- **Swagger / OpenAPI Docs:** `http://localhost:4000/docs`

| Role                           | Identifier                        | Secret / Auth                                                  |
| ------------------------------ | --------------------------------- | -------------------------------------------------------------- |
| **Admin**                      | `admin@deccancare.in`             | `ClinicQ@123`                                                  |
| **Receptionist**               | `reception@deccancare.in`         | `ClinicQ@123`                                                  |
| **Doctor (General Physician)** | `doctor@deccancare.in`            | `ClinicQ@123`                                                  |
| **Doctor (Paediatrician)**     | `rajeshwar@deccancare.in`         | `ClinicQ@123`                                                  |
| **Doctor (Dentist)**           | `ananya@deccancare.in`            | `ClinicQ@123`                                                  |
| **Sample Patients (10)**       | `+919876543201` … `+919876543210` | 6-digit OTP printed in API console (`MESSAGING_PROVIDER=mock`) |

---

## Verification & Measured Benchmarks

All database, Redis, queue, notification, and real-time tests run against real Dockerized **PostgreSQL 16** and **Redis 7** (no database mocks):

- **Format, Lint & Strict TypeScript:** `pnpm format:check && pnpm lint && pnpm typecheck` — passed across `@clinicq/shared`, `@clinicq/api`, and `@clinicq/web`.
- **Backend Test Suite (`pnpm --filter @clinicq/api test`):** **13 test files, 25 tests passed** covering slot generation, state transitions, wait-time math, RBAC, wrong-clinic isolation, Redis-down fail-open booking, DPDP delete-my-data, two-instance Socket.io broadcast over Redis adapter, WhatsApp-to-SMS fallback, deterministic worker restarts, and `X-Hub-Signature-256` webhooks.
- **Double-Booking Concurrency Gate (`booking-50.test.ts`):** **50 parallel requests** targeting the same doctor slot produced **1 HTTP `201`** and **49 HTTP `409 SLOT_TAKEN`**, with `1` active row in PostgreSQL.
- **PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` (`scripts/explain-benchmark.ts`, 10,000 synthetic rows):** Active doctor-day slot query improved from **`0.412 ms`** (without composite schedule index) to **`0.040 ms`** (**10.3x speedup**) using composite index `appointments_doctor_visit_status_idx`.
- **k6 Mixed Concurrency Load Test (`tests/load/k6-booking.js` via Docker `grafana/k6`):** **200 browsing VUs (15s)** + **50 simultaneous booking VUs** executed **14,442 requests (`947.58 req/s`)** with **`7,246 / 7,246` (100%) functional checks passing**, `http_req_duration p(95) = 277.27 ms`, `browse_slots_duration p(95) = 283.02 ms`, `49` expected `409` slot conflicts, and `1` active booking persisted.
- **Frontend Unit Tests (`pnpm --filter @clinicq/web test`):** **2 test files, 3 tests passed** (`SlotGrid`, `ConfirmSheet`).
- **Playwright Multi-Window Real-Time E2E (`node tests/e2e/run-audit.mjs`):** **1 end-to-end scenario passed (`6.6s`)** spanning mobile patient OTP onboarding + slot booking (`375px`), receptionist live check-in, doctor `Call Next` advancing the patient's tracker to `In Consultation` without page reload, public waiting-room board verifying zero patient PII, and admin doctor/schedule screens (`1280px`).
- **Lighthouse Mobile Audit (`/book` production preview):**
  - Performance: **`92`**
  - Accessibility: **`100`**
  - Best Practices: **`96`**
  - SEO: **`91`**

---

## Production Deployment

A single multi-stage [`Dockerfile`](Dockerfile) builds `@clinicq/shared` and `@clinicq/api` (`dist/server.js` and `dist/worker.js`):

- **API Service:** `node apps/api/dist/server.js` (exposes `/health`, `/ready`, `/docs`, Socket.io)
- **Worker Service:** `node apps/api/dist/worker.js`
- **Release Command (pre-traffic):** `pnpm --filter @clinicq/api exec prisma migrate deploy`
- **Redis Requirement:** Configure `--maxmemory-policy noeviction` so BullMQ reminder queues never evict keys.
- **Frontend Hosting:** Deploy static output of `pnpm --filter @clinicq/web build` (`apps/web/dist`) with `VITE_API_URL` pointing at the API origin and `COOKIE_CROSS_SITE=true` when API and web sit on separate domains.

---

## 3-Minute Live Demo Script

1. **Public Discovery & Mobile Slot Booking (`0:00–0:50`)**
   - Open `http://localhost:5173/login` in a mobile viewport (`375px`), sign in with a 10-digit Indian phone (`9849000001`), read the mock OTP from the API console, enter a patient name, and accept the DPDP privacy consent.
   - Select **Deccan Care Clinic** -> **Dr. Rajeshwar Rao** -> pick an open slot today -> confirm booking -> download `.ics` or tap **Watch Live Token**.
2. **Public Waiting-Room Screen (`0:50–1:15`)**
   - Open `http://localhost:5173/board/deccan-care-banjara-hills` on a second monitor/tab. Point out high-contrast large typography displaying token numbers only with zero patient names.
3. **Reception Check-In & Walk-In (`1:15–1:55`)**
   - Open `http://localhost:5173/staff/login` -> `reception@deccancare.in` / `ClinicQ@123`. Switch tabs to **Dr. Rajeshwar Rao**, check in the newly booked patient (triggering a subtle check-in chime and live update), or demonstrate **Add Walk-In** previewing the next open token.
4. **Doctor One-Tap Queue Control & Live Patient Update (`1:55–2:30`)**
   - Log in as `rajeshwar@deccancare.in` / `ClinicQ@123` (automatically opens Dr. Rajeshwar Rao's queue) -> tap **Call Next**. Watch the patient's mobile **Live Queue Tracker** flip immediately to **In Consultation** with `"You are next"` and the waiting-room board advance `#nowServingToken`.
5. **Admin Schedule & Audit Overview (`2:30–3:00`)**
   - Log in as `admin@deccancare.in` / `ClinicQ@123` -> inspect **Doctors**, **Schedules** (showing morning & afternoon split shifts around lunch), and **Leaves** custom-hour overrides.
