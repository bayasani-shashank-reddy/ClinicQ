# ClinicQ — PostgreSQL to MongoDB Migration Guide

> **Branch:** `mongodb` (the original PostgreSQL version remains untouched on `master`).
> **Redis 7** is retained unchanged for BullMQ job queues, OTP/cooldown cache, slot holds, rate limiting, and Socket.io pub/sub.

---

## 1. PostgreSQL Dependency Audit & MongoDB Replacements

| Area | Original PostgreSQL Implementation | MongoDB + Prisma 6 Replacement |
| --- | --- | --- |
| Schema & Provider | `provider = "postgresql"`, `@db.Uuid`, `@db.Date`, `@db.Timestamptz(6)` | `provider = "mongodb"`, UUID strings kept via `@id @default(uuid()) @map("_id")` (preserving all Zod UUID contracts); UTC `DateTime` values stored as BSON `Date` |
| Composite PK (`doctor_days`) | `@@id([doctorId, visitDate])` | `id String @id @default(uuid()) @map("_id")` + `@@unique([doctorId, visitDate], map: "doctor_days_doctor_visit_unique")` (keeps `doctorId_visitDate` queries working) |
| Migrations | `prisma/migrations/*.sql` + `prisma migrate deploy` | Removed SQL migrations on `mongodb` branch; replaced with `prisma db push` + `apps/api/scripts/ensure-indexes.ts` (`pnpm --filter @clinicq/api db:migrate`) |
| Partial Unique Index (`one_booking_per_slot`) | SQL `WHERE status <> 'cancelled'` | MongoDB `partialFilterExpression: { status: { $in: ['booked', 'checked_in', 'in_consultation', 'completed', 'no_show'] } }` (MongoDB does not support `$ne` in partial indexes) |
| Nullable Unique Indexes (`email`, `ref_code`, `outbox_id`) | SQL `@unique` (ignores `NULL` by default) | Explicit partial unique indexes using `{ <field>: { $gt: '' } }` (BSON type bracketing excludes `null`/missing and avoids Prisma JSON protocol's reserved `$type` tag) |
| Idempotent Booking | `one_booking_per_request` unique `(patient_id, idempotency_key)` | Unique index `one_booking_per_request` + `idempotencyKey` checked inside `runBookingTx` before slot collision check |
| Atomic Daily Token Counter (`tokenAllocator.ts`) | Raw SQL `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` on `doctor_days` | Transactional `doctorDay` counter read/update + `appointment.aggregate(_max.tokenNo)` inside MongoDB transaction; concurrent writes trigger `WriteConflict` (`112` / `P2034`) and retry via `withSerializableRetry` |
| Monotonic Event Sequence (`event_seq`) | Raw SQL `INSERT ... ON CONFLICT DO UPDATE` | Transactional `doctorDay.eventSeq` increment inside MongoDB transaction with `RetryableTransactionError` on concurrent init |
| Transaction Retries (`dbRetry.ts`) | Retried PG `40001`, `40P01`, `P2034` (`maxRetries = 3`) | Retries MongoDB `WriteConflict` (`112`), `NoSuchTransaction` (`251`), `TransientTransactionError`, `UnknownTransactionCommitResult`, Prisma `P2034`, and `RetryableTransactionError` (`maxRetries = 25`, jittered backoff) |
| Audit Hash Chain (`audit.ts`) | `SELECT pg_advisory_xact_lock(hashtext('audit:' + clinicId))` | Dedicated `audit_heads` collection keyed by `clinicId` with monotonic `seq` + `headHash`; updated inside the same transaction so concurrent clinic writes serialize strictly with zero chain forks |
| Waitlist FIFO Claim (`waitlist/service.ts`) | `SELECT ... FOR UPDATE SKIP LOCKED` | FIFO `findMany` + conditional `updateMany({ where: { id, status: 'waiting' }, data: { status: 'offered', ... } })` loop |
| Duplicate Webhook Dedup (`webhooks/service.ts`) | Catching `P2002` inside TX | Pre-check `tx.webhookEvent.findUnique` before `create` (so expected duplicate deliveries never abort MongoDB transactions) + `withSerializableRetry` on concurrent races |
| Health / Readiness Probes | `prisma.$queryRaw\`SELECT 1\`` (`postgres: 'ok'`) | `prisma.$runCommandRaw({ ping: 1 })` (`mongodb: 'ok'`, latency in `/admin/system-health`) |
| Nullable Field Filters | `where: { revokedAt: null }`, `deletedAt: null`, `refCode: null` | Explicit `OR: [{ field: null }, { field: { isSet: false } }]` (handles MongoDB documents where optional fields are omitted) + `revokedAt: null` set explicitly on session creation |
| DPDP Erasure (`deleteMyPatientData`) | PG transaction cancelling future bookings & scrubbing PII | Same atomic multi-document transaction wrapped in `withSerializableRetry` (handles concurrent BullMQ worker updates cleanly) |
| Seed & Tests Reset | `TRUNCATE ... RESTART IDENTITY CASCADE` | Ordered `deleteMany()` across leaf → parent collections + `ensureMongoIndexes()` |
| Explain Benchmark | `EXPLAIN (ANALYZE, BUFFERS)` SQL | MongoDB `explain` command with `verbosity: 'executionStats'` |
| Backup & Restore Verification | `pg_dump` / `psql` | `mongodump --archive --gzip` / `mongorestore --nsFrom --nsTo` + index check (`scripts/verify-backup-restore.mjs`) |
| Local Docker | `postgres:16-alpine` | `mongo:7` single-node replica set (`--replSet rs0`), required for MongoDB multi-document transactions |
| CI & Hosting | GitHub Postgres service / Neon Postgres | `supercharge/mongodb-github-action` (`rs0`) in CI; **MongoDB Atlas M0 free tier** SRV URI for hosting |

---

## 2. Critical MongoDB Indexes (`apps/api/src/config/mongoIndexes.ts`)

Run and verify indexes at any time:

```powershell
pnpm --filter @clinicq/api exec prisma db push
pnpm --filter @clinicq/api db:indexes
```

All 12 verified indexes:
- `appointments.one_booking_per_slot` (unique partial: `status: { $in: ['booked', 'checked_in', 'in_consultation', 'completed', 'no_show'] }`)
- `appointments.one_booking_per_request` (unique)
- `appointments.one_token_per_doctor_day` (unique)
- `appointments.appointments_doctor_visit_status_idx`
- `appointments.appointments_ref_code_unique_partial` (unique partial: `ref_code: { $gt: '' }`)
- `users.users_email_unique_partial` (unique partial: `email: { $gt: '' }`)
- `notifications.notifications_outbox_id_unique_partial` (unique partial: `outbox_id: { $gt: '' }`)
- `notifications.notifications_status_scheduled_idx`
- `audit_logs.audit_logs_clinic_created_idx` (descending `created_at: -1`)
- `audit_logs.audit_logs_clinic_seq_unique` (unique partial: `seq: { $gt: 0 }`)
- `doctor_days.doctor_days_doctor_visit_unique` (unique)
- `webhook_events.webhook_events_provider_key_unique` (unique)

---

## 3. MongoDB Atlas Free Tier (M0) Hosting Steps

> **Security:** Never paste your Atlas connection string or passwords in chat or commit `.env`.

1. Create a free **M0** cluster in MongoDB Atlas.
2. Create a database user with **Read and write to any database** permissions (avoid weak passwords).
3. Under **Network Access**, allow your Render outbound IPs (or temporarily `0.0.0.0/0` for a college demo with fake data only).
4. Copy the SRV connection string (`mongodb+srv://<user>:<password>@<cluster>.mongodb.net/clinicq?retryWrites=true&w=majority`).
5. Set `DATABASE_URL` directly in **Render → Environment** (and locally in your shell when pushing schema/indexes/seed):
   ```powershell
   $env:DATABASE_URL="mongodb+srv://..."   # set locally, never commit
   $env:SEED_STAFF_PASSWORD="<strong-password>"
   pnpm --filter @clinicq/api exec prisma db push
   pnpm --filter @clinicq/api db:indexes
   pnpm db:seed
   ```
