# ClinicQ — Progress Tracker (Branch: `mongodb`)

## Done
- **PostgreSQL baseline preserved on branch `master` (`5baf105`):** Voice Assistant (`FR-84`–`FR-96`), QR Receipt (`/pass#<token>`), Staff Scanner (`inspect-by-code`, doctor ownership, clinic isolation), and single-service Render deploy prep.
- **MongoDB 7 Migration (branch `mongodb`, Redis 7 retained):**
  - Full audit table and Atlas guide written in `docs/mongodb-migration.md`.
  - Local `docker-compose.yml` updated to `mongo:7` single-node replica set (`rs0`) + `redis:7-alpine` (`noeviction`). Existing `clinicq-postgres` container left untouched.
  - Prisma 6 schema converted to `provider = "mongodb"` keeping UUID `_id` strings for full API/Zod compatibility, `DoctorDay` single `_id` + unique `(doctorId, visitDate)`, and new `AuditHead` collection to serialize per-clinic SHA-256 audit hash chains without `pg_advisory_xact_lock`.
  - Removed PostgreSQL SQL migrations on `mongodb` branch; added `apps/api/src/config/mongoIndexes.ts` + `apps/api/scripts/ensure-indexes.ts` creating and verifying **12 critical MongoDB indexes**, including `one_booking_per_slot` with `$in` active statuses (no `$ne`) and `{ $gt: '' }` partial unique indexes on nullable `email`, `ref_code`, `outbox_id`.
  - Refactored `dbRetry.ts` (MongoDB `WriteConflict 112` / `P2034` / `TransientTransactionError`, `maxRetries = 25`), `AppError.ts` (`P2002` + `E11000`), `tokenAllocator.ts`, `audit.ts`, `waitlist/service.ts` (FIFO conditional `updateMany`), `webhooks/service.ts` (pre-check before `create` inside retryable TX), `appointments/service.ts` (in-TX `idempotencyKey` check), `auth/service.ts` (`findFirst` for email, explicit `revokedAt: null`, `withSerializableRetry` on DPDP erasure), nullable `{ OR: [{ field: null }, { field: { isSet: false } }] }` filters, `/ready` + `/admin/system-health` (`$runCommandRaw({ ping: 1 })`, `mongodb: 'ok'`), and `SystemHealthPage.tsx`.
  - Updated `seed.ts`, `testDb.ts`, `explain-benchmark.ts`, `run-k6.ts`, `scripts/verify-backup-restore.mjs` (`mongodump`/`mongorestore`), `.env.example`, `.github/workflows/ci.yml`, `Dockerfile`, `render.yaml`, `README.md`, `docs/deployment-and-recovery.md`, and 8 PlantUML `.puml` diagrams.
- **Verified Results on MongoDB 7 (`rs0`) + Redis 7:**
  - API Vitest (`clinicq_test` + Redis `/1`): **`24/24` files, `55/55` tests PASSED** (`59.76s`), including `booking-50.test.ts` (`1364ms`) and `token-allocation.test.ts` (`2528ms`).
  - Web Vitest: **`5/5` files, `23/23` tests PASSED** (`23.91s`).
  - `pnpm lint`, `pnpm typecheck`, `pnpm build` (PWA `31` precache entries): **ALL PASSED** (exit 0).
  - Local `clinicq` DB pushed, all 12 critical indexes verified, seeded (`1` clinic, `16` users, `3` doctors, `66` appointments, `1` doctor_day).
  - `node scripts/verify-backup-restore.mjs`: **PASSED** (`mongodump`/`mongorestore` parity + critical unique/partial indexes verified).

## Next (Requires User Action)
1. Push `master` (or rename to `main`) and `mongodb` to `https://github.com/bayasani-shashank-reddy/ClinicQ.git`.
2. Create a **MongoDB Atlas M0 free tier** cluster and set `DATABASE_URL` yourself as an environment variable in Render (do **not** paste it in chat).
3. Deploy the `mongodb` branch to Render (`render.yaml`), push schema/indexes & seed Atlas from your local shell, and share the **real** HTTPS URL (not `https://YOUR-APP.onrender.com`) for live verification.
4. Manual phone verification checklist: camera QR scan, print/PDF receipt, PWA install, and real microphone speech recognition (`en-IN`, `te-IN`, `hi-IN`).

## Untested
- Live hosted deployment URL (only placeholder `https://YOUR-APP.onrender.com` was provided).
- Real microphone speech recognition in a live browser session.
