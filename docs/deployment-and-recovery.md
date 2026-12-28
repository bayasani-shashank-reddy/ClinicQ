# ClinicQ — Deployment, Operations & Recovery Runbook

---

## 1. Local & Containerized Deployment

### Prerequisites

- Node.js 22+ & pnpm 10+
- Docker & Docker Compose (`postgres:16-alpine`, `redis:7-alpine`)

### Startup Sequence

```powershell
docker compose up -d
pnpm --filter @clinicq/api exec prisma migrate deploy
pnpm db:seed
pnpm dev
```

### Multi-Stage Production Docker Build (`Dockerfile`)

- Compiles `@clinicq/shared`, runs `prisma generate`, and compiles `@clinicq/api` using `tsconfig.build.json` (`dist/server.js`, `dist/worker.js`).
- Runtime image copies production `node_modules` (preserving generated `.prisma/client`) and runs as non-root `node` user.
- Health probes:
  - Liveness: `GET /health` → `200 { status: "ok", service: "clinicq-api" }`
  - Readiness: `GET /ready` → `200 { status: "ready", postgres: "ok", redis: "ok" | "degraded" }`

---

## 2. CI/CD Workflow (`.github/workflows/ci.yml`)

1. **`verify` job:** Installs workspace dependencies, generates Prisma client, pushes/migrates schema against ephemeral PostgreSQL 16 + Redis 7 services, runs `format:check`, `lint`, `typecheck`, `pnpm --filter @clinicq/api build`, all API tests, and Web unit tests + production Vite build.
2. **`deploy` job:** Runs `prisma migrate deploy` when `DATABASE_URL` secret is present on `main`.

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

### Scenario C: PostgreSQL Backup & Restore Verification (`FR-82`)

ClinicQ ships an automated, reproducible backup-and-restore verification script:

```powershell
node scripts/verify-backup-restore.mjs
```

What the script verifies:

1. Executes `pg_dump` against the active `clinicq` PostgreSQL container into a temporary SQL dump.
2. Provisions an isolated scratch database (`clinicq_restore_verify`), restores the dump completely via `psql`.
3. Verifies table existence, exact row count parity across `clinics`, `users`, `doctors`, `appointments`, and `doctor_days`, and verifies unique constraints (`one_booking_per_slot`, `one_token_per_doctor_day`).
4. Records the verification result into `system_health_events` and drops the scratch database cleanly.
