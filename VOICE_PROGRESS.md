# ClinicQ Voice Assistant — Progress Tracker

## Done
- **Phase 1 (`f660bc9`):** Git initialized inside `ClinicQ/` (`.gitignore` excludes `.env`, `node_modules/`, `dist/`), baseline snapshot `7c0dddb`. Created dedicated `clinicq_test` DB + Redis DB `/1`. Baseline Web Vitest: `3/3` files (`10/10` passed). Baseline API Vitest: `20/21` files (`40/41` passed; 1 pre-existing failure in `tests/integration/phase5-completion.test.ts:166` omitting `Idempotency-Key` — untouched).
- **Phase 2 (`bcafc04`):** Shared Zod schemas (`voice.schema.ts`) & `RuleBasedVoiceIntentParser` behind `VoiceIntentParser` interface for `en-IN`, `te-IN`, `hi-IN` (native + mixed speech). `voiceParser.test.ts`: `7/7` PASSED.
- **Phase 3 (`a2456e1`):** Backend `POST /voice/resolve` reusing `getPublicDoctorSlots`, `listPatientAppointments`, `getPatientQueueSnapshot`; transcript redaction in `logger.ts`. `voice.test.ts` on `clinicq_test` + Redis `/1`: `2/2` PASSED.
- **Phases 4–7 (`155c305`):** `speech.ts`, `VoiceConsentDialog.tsx`, `VoiceAssistantPanel.tsx`, mounted in `PatientLayout.tsx`, localized in `en.json`, `hi.json`, `te.json`. Web Vitest: `4/4` files (`15/15` passed).
- **Phase 8:** Fixed lint warnings in `service.ts` + mobile Telugu placeholder polish in `VoiceAssistantPanel.tsx`. Playwright E2E `tests/e2e/voice-assistant.spec.ts`: `2/2` PASSED (`10.7s`) on isolated ports `4017`/`5177` with real backend & 4 screenshots captured. Lint & typecheck PASSED across all 3 packages.
- **Phase 9 (`c2e48d4`):** Added `docs/voice-assistant/` (`README.md` with `FR-84`–`FR-96`, RTM, architecture, demo steps, limitations, 3 PlantUML `.puml` diagrams, 4 screenshots) and updated `docs/requirements-traceability-matrix.md`.
- **Hardening & Full Verification:**
  - Added algorithmic Devanagari/Telugu → Latin transliteration & phonetic matching (`packages/shared/src/voice/transliterate.ts`), upgraded `parser.ts` (postposition stripping + Indic clinic regex) and `voice/service.ts` (cross-script/phonetic matches ALWAYS ask confirmation via `needsClarification: true`).
  - Confirmed `Idempotency-Key` is required by design in `appointments/controller.ts:23-31` and fixed `phase5-completion.test.ts:162` to supply it.
  - Added missing tests: Telugu/Hindi script doctor & clinic DB matching, authenticated `queue_status` (`yourToken: 3`, `nowServingToken: 1`, `patientsAhead: 1`), authenticated `history`, `no_speech` error, and `EN`/`TE`/`HI` preference persistence.
  - Full API Vitest: **`23/23` files, `53/53` tests PASSED** (`79.36s`).
  - Full Web Vitest: **`4/4` files, `16/16` tests PASSED** (`8.09s`).
  - Playwright E2E (`4017`/`5177`): **`2/2` PASSED** (`12.2s`).
  - `pnpm lint`, `pnpm typecheck`, `pnpm build` (Web PWA `29` precache entries): **ALL PASSED** (exit 0).
  - Dev DB `clinicq` verified untouched (`1` clinic, `67` appointments).

## Next
- Manual testing of **real microphone speech recognition** (`en-IN`, `te-IN`, `hi-IN`) by user in a browser (currently marked **untested**).
- Note: User's previous message ended with `My manual test failures:` with no items listed — paste any failures to fix them next.

## Problems / Notes
- `docker compose up -d` conflicted with existing healthy `clinicq-postgres` / `clinicq-redis` containers from sibling folder; reused non-destructively with dedicated `clinicq_test` DB.
- Existing app was listening on `127.0.0.1:5173`, so `tests/e2e/run-voice-e2e.mjs` runs on isolated ports `4017`/`5177`.
- Real speech recognition in a live microphone browser session is **untested** (headless Playwright only verified mocked Web Speech API & unsupported fallback).
