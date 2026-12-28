# ClinicQ — Deployment, Operations & Recovery Runbook

---

## 1. Local & Containerized Deployment

### Prerequisites

- Node.js 22+ & pnpm 12+
- Docker & Docker Compose (`mongo:7` replica set `rs0`, `redis:7-alpine`)

### Startup Sequence

```powershell
docker compose up -d
pnpm --filter @clinicq/api exec prisma db push
pnpm --filter @clinicq/api db:indexes
pnpm db:seed
pnpm dev
```

### Multi-Stage Production Docker Build (`Dockerfile`)

- Compiles `@clinicq/shared`, runs `prisma generate`, builds `@clinicq/api` (`dist/server.js`, `dist/worker.js`) and `@clinicq/web` (`dist/` with same-origin `VITE_API_URL=""`).
- Runtime image copies production `node_modules` (preserving generated `.prisma/client`) and runs as non-root `node` user.
- Health probes:
  - Liveness: `GET /health` → `200 { status: "ok", service: "clinicq-api" }`
  - Readiness: `GET /ready` → `200 { status: "ready", mongodb: "ok", redis: "ok" | "degraded" }`

---

## 2. CI/CD Workflow (`.github/workflows/ci.yml`)

1. **`verify` job:** Installs workspace dependencies, starts MongoDB 7 single-node replica set (`rs0`) + Redis 7, generates Prisma client, pushes schema & verifies critical indexes (`db:indexes`), runs `format:check`, `lint`, `typecheck`, `pnpm --filter @clinicq/api build`, all API tests, and Web unit tests + production Vite build.
2. **`deploy` job:** Runs `prisma db push` and `db:indexes` when `PRODUCTION_DATABASE_URL` secret is present on `main`.

---

## 3. Incident Runbooks

### Scenario A: Redis Outage / Restart

1. Monitor `/ready` (`redis: "degraded"`) and `/admin/system-health`.
2. **Expected behavior:** Booking, slot browsing, queue check-in/call-next, and OTP login (via `otp_challenges` DB fallback) remain operational.
3. Notifications accumulate safely in `notification_outbox (status = 'pending')`.
4. Once Redis recovers, `recovery.worker.ts` automatically drains pending outbox rows within ≤60 seconds without duplicating sent messages.

### Scenario B: Dead-Letter Queue (DLQ) Notification Backlog

1. Open `/staff/system-health` (Admin role) or query `GET /notifications/dlq`.
2. Inspect provider error codes (e.g., invalid WhatsApp template ID vs upstream timeout).
3. Replay single or failed DLQ jobs cleanly via `POST /notifications/dlq/:id/retry`.

### Scenario C: MongoDB Backup & Restore Verification (`FR-82`)

ClinicQ ships an automated, reproducible backup-and-restore verification script:

```powershell
node scripts/verify-backup-restore.mjs
```

What the script verifies:

1. Executes `mongodump --archive --gzip` against the active `clinicq-mongo` replica set container.
2. Drops and restores into an isolated scratch database (`clinicq_restore_verify`) using `mongorestore`.
3. Verifies exact document count parity across `clinics`, `users`, `doctors`, `appointments`, and `doctor_days`, and verifies critical unique/partial indexes (`one_booking_per_slot`, `one_booking_per_request`, `one_token_per_doctor_day`).
4. Records the verification result into `system_health_events` and drops the scratch database cleanly.
