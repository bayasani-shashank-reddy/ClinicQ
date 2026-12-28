# ClinicQ Voice Assistant — Software Engineering Documentation

**Feature Title:** ClinicQ Voice Assistant (`FR-84` – `FR-96`)  
**Scope:** Non-EMR multilingual booking, queue tracking, and appointment management assistant (`en-IN`, `te-IN`, `hi-IN`) reusing existing ClinicQ backend APIs, slot engine, booking transaction, idempotency, notifications, and QR pass pipeline. No paid AI API key or external LLM provider.

---

## 1. Functional Requirements (`FR-84` – `FR-96`)

| ID | Title | Priority | Summary & Enforcement |
| :--- | :--- | :---: | :--- |
| **FR-84** | Multilingual Intent & Entity Schema | High | Shared Zod schemas (`voice.schema.ts`) covering 10 intents (`book`, `find_slots`, `search_doctors`, `search_clinics`, `upcoming`, `history`, `queue_status`, `cancel`, `reschedule`, `unknown`) and fields (`clinic`, `doctor`, `specialization`, `service`, `date`, `timePreference`, `exactTime`, `language`, `area`, `nearMe`, `appointmentRef`). |
| **FR-85** | Rule-Based Multilingual Parser | High | `RuleBasedVoiceIntentParser` behind `VoiceIntentParser` interface supporting English (`en-IN`), Telugu (`te-IN` native script & Tanglish), and Hindi (`hi-IN` Devanagari & Hinglish) without any paid API. |
| **FR-86** | Real DB Resolution & Multi-Turn Context | High | `POST /voice/resolve` resolves clinics, active doctors, services, and real slots strictly from PostgreSQL (`getPublicDoctorSlots`), preserving turn context via client-roundtripped `VoiceContext`. |
| **FR-87** | Safe Disambiguation & Date Validation | High | Evaluates relative dates strictly in `Asia/Kolkata`, rejects past/invalid calendar dates (`2026-02-30`, `32/12/2026`), never silently matches similar doctor names (`"Dr. Rajesh"` vs `"Dr. Rajeshwar Rao"` prompts clarification), and asks for an area on `"near me"` when GPS coordinates are unavailable. |
| **FR-88** | Explicit Confirmation & Idempotent Booking | High | Returns a structured confirmation card (`clinic`, `doctor`, `service`, `date`, `time`, `patient`, `token`) without mutating DB state. Booking runs **only** on explicit Confirm tap via existing `POST /appointments` with `Idempotency-Key` and synchronous double-tap guard. |
| **FR-89** | Conflict Recovery & Alternative Slots | High | On `409 SLOT_TAKEN` or days with zero open slots (holidays, leaves, split shifts, full bookings, waitlist holds), reports the real backend reason and offers real alternative slots from upcoming days. |
| **FR-90** | Post-Booking Artifacts & Notifications | High | Reuses `QrPassCard` (`GET /appointments/:id/pass`) to show reference code, `#token`, QR pass, and links to `/live` and `/appointments`. Existing transactional outbox notifications fire unchanged. |
| **FR-91** | Web Speech API Layer & Graceful Errors | High | Feature-detected `SpeechRecognition` / `webkitSpeechRecognition` with start/stop/cancel, live editable transcript, typed fallback, spoken replies (`speechSynthesis`), and explicit error handling (`permission_denied`, `no_speech`, `network`, `audio_capture`, `unsupported`). |
| **FR-92** | Voice Privacy Consent & Zero Audio/Logs | High | Explicit consent modal before first mic use disclosing browser vendor cloud audio processing. Zero audio recorded/stored, zero transcripts logged (`logger.ts` redacts `req.body.text`, `transcript`, `parsedIntent.rawText`), OTPs/passwords/QR tokens scrubbed from speech. |
| **FR-93** | Patient Assistance Intents | High | Authenticated `patient` access to `queue_status` (my token, now serving, patients ahead, wait range), `upcoming`, `history`, `cancel`, and `reschedule` reusing `listPatientAppointments`, `getPatientQueueSnapshot`, `PATCH /appointments/:id/cancel`, and `PATCH /appointments/:id/reschedule`. |
| **FR-94** | Ownership, Auth & Cutoff Enforcement | High | Unauthenticated private requests return `needsAuth: true`. Backend filters strictly to `actor.sub`, returns no details for another patient's `CQ-XXXXXX` ref, enforces 60-minute cutoff, and requires explicit confirmation before any mutation. |
| **FR-95** | Non-EMR Medical Boundary | High | Symptom/diagnosis/medicine requests trigger a localized disclaimer redirecting urgent cases to immediate medical care and offering booking assistance only. |
| **FR-96** | Teal Design System, Preferences & A11y | Medium | Reuses ClinicQ medical teal tokens (`#0F766E`), persists selected language in `i18n` + `localStorage` + `PATCH /auth/me/preferences`, includes animated listening indicator, keyboard shortcuts (`Enter`/`Escape`), and `aria-live` announcements without redesigning existing pages. |

---

## 2. Requirements Traceability Matrix

| FR ID | Code Implementation | Tests |
| :--- | :--- | :--- |
| FR-84 | `packages/shared/src/schemas/voice.schema.ts` | `apps/api/tests/unit/voiceParser.test.ts` |
| FR-85 | `packages/shared/src/voice/parser.ts` | `apps/api/tests/unit/voiceParser.test.ts` |
| FR-86 | `apps/api/src/modules/voice/service.ts`, `routes.ts` | `apps/api/tests/integration/voice.test.ts` |
| FR-87 | `apps/api/src/modules/voice/service.ts`, `parser.ts` | `voiceParser.test.ts`, `voice.test.ts`, `tests/e2e/voice-assistant.spec.ts` |
| FR-88 | `apps/web/src/features/voice/VoiceAssistantPanel.tsx` + `POST /appointments` | `voice.test.ts`, `apps/web/src/tests/VoiceAssistant.test.tsx` |
| FR-89 | `apps/api/src/modules/voice/service.ts`, `VoiceAssistantPanel.tsx` | `voice.test.ts`, `VoiceAssistant.test.tsx` |
| FR-90 | `VoiceAssistantPanel.tsx` (`QrPassCard`) | `voice.test.ts`, `VoiceAssistant.test.tsx` |
| FR-91 | `apps/web/src/features/voice/speech.ts`, `VoiceAssistantPanel.tsx` | `VoiceAssistant.test.tsx`, `voice-assistant.spec.ts` |
| FR-92 | `VoiceConsentDialog.tsx`, `speech.ts`, `apps/api/src/config/logger.ts` | `voiceParser.test.ts`, `voice.test.ts`, `VoiceAssistant.test.tsx` |
| FR-93 | `apps/api/src/modules/voice/service.ts`, `VoiceAssistantPanel.tsx` | `voice.test.ts` |
| FR-94 | `apps/api/src/modules/voice/service.ts` + existing appointment guards | `voice.test.ts` |
| FR-95 | `parser.ts`, `voice/service.ts` | `voiceParser.test.ts`, `voice.test.ts` |
| FR-96 | `VoiceAssistantPanel.tsx`, `PatientLayout.tsx`, `en/hi/te.json` | `VoiceAssistant.test.tsx`, `voice-assistant.spec.ts` |

---

## 3. Architecture Overview

```text
Patient Browser (React 19 PWA)
  ├── VoiceConsentDialog (explicit consent before first mic use)
  ├── speech.ts (Web Speech API / webkit + speechSynthesis + secret scrubber)
  └── VoiceAssistantPanel (teal UI, live editable transcript, confirmation card, QrPassCard)
        │
        ├── POST /voice/resolve  ──► apps/api/src/modules/voice/
        │                              ├── RuleBasedVoiceIntentParser (@clinicq/shared)
        │                              ├── PostgreSQL (clinics, doctors, services, appointments)
        │                              ├── getPublicDoctorSlots() [reused]
        │                              ├── listPatientAppointments() [reused]
        │                              └── getPatientQueueSnapshot() [reused]
        │
        ├── POST/DELETE /slots/hold      [reused]
        ├── POST /appointments           [reused, Idempotency-Key]
        ├── PATCH /appointments/:id/cancel     [reused]
        ├── PATCH /appointments/:id/reschedule [reused]
        ├── GET /appointments/:id/pass         [reused]
        └── PATCH /auth/me/preferences         [reused]
```

---

## 4. Diagrams

- Use Case Diagram: [use_case_voice_assistant.puml](./use_case_voice_assistant.puml)
- Booking Sequence Diagram: [sequence_voice_booking.puml](./sequence_voice_booking.puml)
- Queue & Appointment Management Sequence Diagram: [sequence_voice_manage_appointment.puml](./sequence_voice_manage_appointment.puml)

---

## 5. Manual Demo Steps

1. Start PostgreSQL 16 + Redis 7, API (`pnpm dev:api`), worker (`pnpm dev:worker`), and web (`pnpm dev:web`).
2. Open `http://localhost:5173/book` and tap the teal **Voice Assistant** floating button.
3. Click the mic button → review and accept the **Voice Microphone Consent** modal (or decline and use typing only).
4. Test **ambiguous name safety**: type or say `"Book Dr. Rajesh tomorrow morning"` → assistant asks `"Did you mean Dr. Rajeshwar Rao?"`.
5. Test **near me**: type `"Find clinics near me"` → assistant explains GPS coordinates are not stored and asks for an area while listing clinics.
6. Test **real multilingual commands**:
   - Switch to `తె` and try `"రేపు ఉదయం ఖాళీ స్లాట్‌లు చూపించు"`.
   - Switch to `हि` and try `"कल सुबह खाली स्लॉट दिखाओ"`.
7. Sign in via `/login` OTP flow, pick an open slot in the assistant, verify the **Confirmation Card**, tap **Confirm Booking**, and inspect the `#token`, reference code, and QR pass!
8. Ask `"My live token"`, `"My upcoming appointments"`, `"Cancel <CQ-REF>"`, or `"Reschedule <CQ-REF>"` and confirm explicit prompts.

---

## 6. Limitations

- **Real microphone speech recognition** (`en-IN`, `te-IN`, `hi-IN`) in live browsers is **untested** in headless automation and must be tested manually by a user speaking into a real microphone.
- Clinic GPS latitude/longitude coordinates are not stored in the schema, so `"near me"` asks for an area/locality instead of computing distance.
- Browser Web Speech API availability varies by browser (Chrome/Edge provide best support; Firefox often requires typed fallback) and the browser vendor may process audio in its cloud.
