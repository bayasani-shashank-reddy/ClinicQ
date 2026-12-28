# ClinicQ Voice Assistant — Progress Tracker

## Done
- **Phase 1 (`f660bc9`):** Git initialized inside `ClinicQ/` (`.gitignore` excludes `.env`, `node_modules/`, `dist/`), baseline snapshot `7c0dddb`. Created dedicated `clinicq_test` DB + Redis DB `/1`. Baseline Web Vitest: `3/3` files (`10/10` passed). Baseline API Vitest: `20/21` files (`40/41` passed; 1 pre-existing failure in `tests/integration/phase5-completion.test.ts:166` omitting `Idempotency-Key` — untouched).
- **Phase 2 (`bcafc04`):** Shared Zod schemas (`voice.schema.ts`) & `RuleBasedVoiceIntentParser` behind `VoiceIntentParser` interface for `en-IN`, `te-IN`, `hi-IN` (native + mixed speech). `voiceParser.test.ts`: `7/7` PASSED.
- **Phase 3 (`a2456e1`):** Backend `POST /voice/resolve` reusing `getPublicDoctorSlots`, `listPatientAppointments`, `getPatientQueueSnapshot`; transcript redaction in `logger.ts`. `voice.test.ts` on `clinicq_test` + Redis `/1`: `2/2` PASSED.
- **Phases 4–7 (`155c305`):** `speech.ts`, `VoiceConsentDialog.tsx`, `VoiceAssistantPanel.tsx`, mounted in `PatientLayout.tsx`, localized in `en.json`, `hi.json`, `te.json`. Web Vitest: `4/4` files (`15/15` passed).
- **Phase 8:** Fixed lint warnings in `service.ts` + mobile Telugu placeholder polish in `VoiceAssistantPanel.tsx`. Playwright E2E `tests/e2e/voice-assistant.spec.ts`: `2/2` PASSED (`10.7s`) on isolated ports `4017`/`5177` with real backend & 4 screenshots captured. Lint & typecheck PASSED across all 3 packages.
- **Phase 9 (`c2e48d4`):** Added `docs/voice-assistant/` (`README.md` with `FR-84`–`FR-96`, RTM, architecture, demo steps, limitations, 3 PlantUML `.puml` diagrams, 4 screenshots) and updated `docs/requirements-traceability-matrix.md`.
- **Hardening & Full Verification (`47084eb`, `e8732b2`):**
  - Added algorithmic Devanagari/Telugu → Latin transliteration & phonetic matching (`packages/shared/src/voice/transliterate.ts`), upgraded `parser.ts` (postposition stripping + Indic clinic regex) and `voice/service.ts` (cross-script/phonetic matches ALWAYS ask confirmation via `needsClarification: true`).
  - Confirmed `Idempotency-Key` is required by design in `appointments/controller.ts:23-31` and fixed `phase5-completion.test.ts:162` to supply it.
  - Added missing tests: Telugu/Hindi script doctor & clinic DB matching, authenticated `queue_status`, authenticated `history`, `no_speech` error, and `EN`/`TE`/`HI` preference persistence.
- **Part 1 — QR Receipt:**
  - Root cause reproduced: QR encoded bare opaque `v2.<id>.<ref>.<exp>.<sig>` instead of a URL.
  - Fixed `qr.ts` (`extractQrToken`, `buildQrPassUrl`, `maskPatientName`, `maskPhone`) and `QrPassCard.tsx` to encode `https://<app>/pass#<signed-token>`.
  - Added rate-limited `POST /appointments/receipt` (POST keeps signed token out of URL logs/Referer), returning masked patient info and zero medical data.
  - Added public `PassReceiptPage.tsx` (`/pass`) with print/save as PDF and clear banners for expired, cancelled, completed, no-show, invalid/tampered, and missing passes.
- **Part 2 — Staff Scanning:**
  - Added `POST /queue/inspect-by-code` (receptionist, admin, doctor) supporting new `/pass#...` URLs, old bare `v2.` tokens, and ref codes, enforcing clinic isolation (`403 WRONG_CLINIC`) and doctor ownership (`403 FORBIDDEN`).
  - Updated `lookupAppointmentByRef()` to enforce doctor ownership (`doctor: { userId: actor.sub }`).
  - Updated `QrCheckInDialog.tsx` (camera denied/no camera errors, full details preview, read-only `Inspect Pass` mode for doctors) and `QueueBoard.tsx` (**Scan Pass** button for doctors).
- **Part 3 — Publish Prep (Ready for External Accounts):**
  - Added `PUBLIC_APP_URL`, `SERVE_WEB_DIST`, `RUN_WORKER_IN_PROCESS`, `DEMO_MODE` (off by default, patient-only, `crypto.timingSafeEqual`), `DEMO_PATIENT_CODE`, `SEED_STAFF_PASSWORD` (seed throws in production if unset).
  - Single-service SPA serving in `app.ts` including HTML-navigation guard for colliding routes (`/appointments`, `/notifications`, `/board/:clinicSlug`).
  - In-process BullMQ worker option in `server.ts`.
  - Added `GET /auth/demo-config` (returns `{ demoMode }` only, never leaks code) and demo hint in `OtpLogin.tsx`.
  - Same-origin API/Socket fallback in `apps/web/src/lib/api.ts`.
  - Updated `Dockerfile` and added `render.yaml` (Render free Docker web service + free Key Value Redis with `noeviction` + external Neon free Postgres).
- **Verified Suite (after final `app.ts` & test fixes):**
  - API Vitest (`clinicq_test` + Redis `/1`): **`24/24` files, `55/55` tests PASSED** (`65.48s`).
  - Web Vitest: **`5/5` files, `23/23` tests PASSED** (`7.36s`).
  - `pnpm lint`, `pnpm typecheck`, `pnpm build` (Web PWA `31` precache entries): **ALL PASSED** (exit 0).

## Next (Requires User Accounts / Secrets)
1. Create a **private GitHub repo** and push `ClinicQ/` (no `gh` CLI installed, no remote configured yet).
2. Create a **Neon free Postgres** database and provide/set `DATABASE_URL` (run `prisma migrate deploy` + `SEED_STAFF_PASSWORD=<strong-password> pnpm db:seed`).
3. Create a **Render** account and deploy via Blueprint (`render.yaml`), setting `DATABASE_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN`, `DEMO_PATIENT_CODE` (6 digits), and `SEED_STAFF_PASSWORD` (strong password replacing `ClinicQ@123`).
4. Verify live HTTPS URL end-to-end: login, book, QR receipt, receptionist & doctor scanners, check-in, and voice.
5. Manual testing of **real microphone speech recognition** (`en-IN`, `te-IN`, `hi-IN`) by user in a browser (currently **untested**).

## Problems / Notes
- `docker compose up -d` conflicted with existing healthy `clinicq-postgres` / `clinicq-redis` containers from sibling folder; reused non-destructively with dedicated `clinicq_test` DB.
- Existing app was listening on `127.0.0.1:5173`, so `tests/e2e/run-voice-e2e.mjs` runs on isolated ports `4017`/`5177`.
- `gh` CLI is not installed and no git remote is set; external hosting requires user account creation and secrets.
- Real speech recognition in a live microphone browser session is **untested** (headless Playwright only verified mocked Web Speech API & unsupported fallback).
