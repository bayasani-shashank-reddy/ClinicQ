# ClinicQ — System Architecture & Privacy Threat Model

---

## 1. High-Level Multi-Tenant Architecture

```mermaid
flowchart LR
  subgraph Clients
    P["Patient PWA (375px+)<br/>EN / TE / HI + QR Pass"]
    S["Staff & Admin Console (1280px+)<br/>Queue + Analytics + System Health"]
    TV["Waiting Room TV Board<br/>Tokens Only (Zero PII) + Voice"]
  end

  subgraph Edge["Express 5 API Cluster"]
    MW["Helmet + CORS + Trace/ReqID<br/>Sliding-Window Rate Limit + JWT/ABAC"]
    MOD["Modular Services:<br/>Auth / Slots / Booking / Queue /<br/>Waitlist / Analytics / Webhooks"]
    IO["Socket.io Server<br/>(@socket.io/redis-adapter + eventSeq)"]
  end

  subgraph Workers["BullMQ Background Workers"]
    W1["Reminder & OTP Worker<br/>(Circuit Breaker + Jitter Backoff)"]
    W2["Outbox Recovery & Waitlist Expiry<br/>(60s Scheduler)"]
    W3["Nightly EMA / Avg Calibration"]
    DLQ["Dead-Letter Queue (clinicq-dlq)"]
  end

  subgraph Data["Authoritative Storage"]
    PG[("PostgreSQL 16 (Source of Truth)<br/>Row-Locked Token Counter<br/>notification_outbox / webhook_events<br/>queue_events / tamper-evident audit_logs")]
    RD[("Redis 7 (Optional Acceleration)<br/>120s Holds / OTP / Rate Limit / BullMQ / PubSub")]
  end

  P & S & TV -->|HTTPS REST| MW --> MOD --> PG
  P & S & TV <-->|WebSocket + Snapshot Sync| IO
  IO <-->|Pub/Sub| RD
  MOD -->|120s Soft Holds| RD
  MOD -->|Transactional Outbox| PG
  W2 -->|Poll Pending Outbox| PG
  W1 -->|Process Jobs + SMS Fallback| RD
  W1 -->|Exhausted Jobs| DLQ
```

---

## 2. Redis Outage Fallback Guarantees (PostgreSQL = Authoritative Truth)

| Subsystem                    | Normal Mode (Redis OK)                                                           | Degraded Mode (Redis Offline)                                                                                                  |
| :--------------------------- | :------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| **Patient OTP**              | Stored in Redis (`5m TTL`) + queued via BullMQ `clinicq-messages`.               | Falls back seamlessly to PostgreSQL `otp_challenges` table + direct provider send (`Mock`/`MSG91`).                            |
| **Slot Holds**               | Soft 120s hold (`SET NX EX 120`) protects patient during confirmation.           | Returns `{ held: false, degraded: true }`; booking proceeds cleanly via Postgres transaction.                                  |
| **Appointment Booking**      | Hold cleared post-commit; booking serialized by Postgres `one_booking_per_slot`. | **Unaffected:** 100% enforced by PostgreSQL transactions + `one_booking_per_slot` + row-locked `next_token_no`.                |
| **Queue Updates**            | Broadcast via Socket.io Redis adapter across API instances (`<1s`).              | Single-instance Socket.io in-memory emit + client **15s auto-polling fallback** + `sync:snapshot`.                             |
| **Background Notifications** | Enqueued onto BullMQ immediately post-commit alongside `notification_outbox`.    | `notification_outbox` row safely stays `pending` in PostgreSQL; `recovery.worker.ts` replays automatically when Redis returns. |
| **Rate Limiting**            | Redis sorted-set sliding window (`rl_sw:*`).                                     | Fails open cleanly with warning log so legitimate clinic traffic is never blocked.                                             |

---

## 3. Privacy Threat Model (DPDP & Healthcare Non-EMR Boundaries)

| Threat / Risk                           | Mitigation Implemented in ClinicQ                                                                                                                                                                                                                                                                              |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting Room TV Screen PII Exposure** | `/board/:clinicSlug` and `board:updated` project strictly `doctorName`, `specialization`, `nowServingToken`, `queueStatus`, and `delayNote`. Patient names, phones, and appointment IDs are never serialized. Automated assertions in `queue.test.ts` and `clinic-flow.spec.ts` enforce this continuously.     |
| **Cross-Clinic Tenant Data Leakage**    | All staff endpoints extract `clinicId` from verified JWT claims (`req.user.clinicId`), never trusting client-supplied `clinicId` headers/query params for authorization. Tested across `clinicSetup.test.ts`, `queue.test.ts`, and `analytics.test.ts`.                                                        |
| **Unauthorized QR Code Guessing**       | QR appointment passes are signed with HMAC-SHA256 (`v1.<id>.<refCode>.<sig>`) verified in constant time and scoped to the staff user's `clinicId`.                                                                                                                                                             |
| **Audit Log Tampering**                 | `audit_logs` maintains a per-clinic SHA-256 hash chain (`previous_hash` → `entry_hash`) enabling detection of deleted or modified historical entries.                                                                                                                                                          |
| **DPDP Patient Rights**                 | Patients explicitly accept non-EMR DPDP consent during onboarding, can view/correct their name & quiet hours (`FR-79`), export all personal data in JSON (`FR-78`), revoke active sessions (`FR-75`), opt out via `STOP` or UI preferences (`FR-21`), and trigger permanent anonymization (`DELETE /auth/me`). |
| **Scope Safety Guardrails**             | Zero medical diagnoses, clinical notes, lab results, prescriptions, payments, or emergency medical triage rules exist in the schema or APIs.                                                                                                                                                                   |
