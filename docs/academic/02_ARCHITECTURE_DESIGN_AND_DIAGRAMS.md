# Part 2 — System Architecture & All 8 Engineering Diagrams

## 14. Layered Multi-Tenant System Architecture

ClinicQ implements a **modular monolith backend** (`Express 5 + Prisma + Socket.io + BullMQ Worker`) paired with a **Progressive Web App frontend** (`React 19 + Vite 6 + Tailwind CSS + TanStack Query`) and a shared strict-TypeScript validation package (`@clinicq/shared` with Zod + queue fairness purity helpers). PostgreSQL 16 serves as the durable transactional source of truth; Redis 7 accelerates soft slot holds, pub/sub WebSocket synchronization across nodes, rate-limiting buckets, and BullMQ reminder delivery.

---

## 15. Entity-Relationship Diagram (20 Prisma Tables)

Derived directly from `apps/api/prisma/schema.prisma`:

```mermaid
erDiagram
    CLINICS ||--o{ USERS : employs
    CLINICS ||--o{ DOCTORS : registers
    CLINICS ||--o{ CLINIC_SERVICES : offers
    CLINICS ||--o{ APPOINTMENTS : hosts
    CLINICS ||--o{ APPOINTMENT_WAITLIST : tracks
    CLINICS ||--o{ QUEUE_EVENTS : logs
    CLINICS ||--o{ NOTIFICATION_TEMPLATES : customizes
    CLINICS ||--o{ PATIENT_FEEDBACK : collects
    CLINICS ||--o{ AUDIT_LOGS : records
    CLINICS ||--o{ SYSTEM_HEALTH_EVENTS : monitors
    CLINICS ||--o{ SHIFT_HANDOVERS : logs

    USERS ||--o| DOCTORS : profile
    USERS ||--o{ USER_SESSIONS : holds
    USERS ||--o{ APPOINTMENTS : books
    USERS ||--o{ APPOINTMENT_WAITLIST : joins
    USERS ||--o{ QUEUE_EVENTS : triggers
    USERS ||--o{ PATIENT_FEEDBACK : submits
    USERS ||--o{ AUDIT_LOGS : acts
    USERS ||--o{ SHIFT_HANDOVERS : authors

    DOCTORS ||--o{ DOCTOR_SCHEDULES : defines
    DOCTORS ||--o{ SCHEDULE_EXCEPTIONS : overrides
    DOCTORS ||--o{ APPOINTMENTS : consults
    DOCTORS ||--o{ DOCTOR_DAYS : aggregates
    DOCTORS ||--o{ APPOINTMENT_WAITLIST : waitlists
    DOCTORS ||--o{ QUEUE_EVENTS : streams
    DOCTORS ||--o{ PATIENT_FEEDBACK : receives

    CLINIC_SERVICES ||--o{ APPOINTMENTS : categorizes
    CLINIC_SERVICES ||--o{ APPOINTMENT_WAITLIST : requests

    APPOINTMENTS ||--o{ QUEUE_EVENTS : emits
    APPOINTMENTS ||--o{ NOTIFICATIONS : triggers
    APPOINTMENTS ||--o| PATIENT_FEEDBACK : rated_by

    CLINICS {
        uuid id PK
        string name
        string slug UK
        string timezone
        jsonb settings
    }
    USERS {
        uuid id PK
        enum role "patient|doctor|receptionist|admin|system_admin"
        string phone UK
        string email UK
        uuid clinic_id FK
        jsonb permissions
        timestamp deleted_at
    }
    DOCTORS {
        uuid id PK
        uuid clinic_id FK
        uuid user_id UK
        string specialization
        int slot_minutes
        string room_label
        jsonb draft_ranges
    }
    APPOINTMENTS {
        uuid id PK
        uuid clinic_id FK
        uuid doctor_id FK
        uuid patient_id FK
        date visit_date
        timestamptz slot_start
        int token_no
        string ref_code UK
        enum status "booked|checked_in|in_consultation|completed|cancelled|no_show"
    }
    DOCTOR_DAYS {
        uuid doctor_id PK
        date visit_date PK
        int now_serving_token
        int next_token_no
        bigint event_seq
        string fairness_policy
        string room_label
    }
    SHIFT_HANDOVERS {
        uuid id PK
        uuid clinic_id FK
        uuid author_user_id FK
        string shift_label
        string summary
        int pending_count_snapshot
    }
```

---

## 16. Use Case Diagram

```mermaid
flowchart LR
    P(("Patient"))
    R(("Receptionist"))
    D(("Doctor"))
    A(("Clinic Admin"))
    S(("System Admin"))

    subgraph ClinicQ Platform
        UC1["Sign in via WhatsApp/SMS OTP + DPDP Consent"]
        UC2["Browse Clinics, Doctors & Smart Slot Grid"]
        UC3["Book / Reschedule / Cancel Slot & Download QR Pass"]
        UC4["Join Waitlist & Accept/Decline Timed Offer"]
        UC5["Watch Live Token Tracker & Rate Completed Visit"]
        UC6["Scan QR Pass (Camera / Image / CQ-Ref) & Walk-In Intake"]
        UC7["Log Receptionist Shift Handover & Override Queue Priority"]
        UC8["Call Next, Complete, No-Show, Pause Queue, Request Leave"]
        UC9["Manage Doctors, Rooms, Draft/Publish Schedules, Approve Leave"]
        UC10["Reassign Substitute Doctor, Bulk Closures, Export Analytics"]
        UC11["Inspect Cross-Clinic Overview, Clinics & DLQ Health"]
    end

    P --> UC1
    P --> UC2
    P --> UC3
    P --> UC4
    P --> UC5
    R --> UC6
    R --> UC7
    D --> UC8
    A --> UC7
    A --> UC9
    A --> UC10
    S --> UC11
```

---

## 17. Activity Diagram (Patient OTP Auth + QR Check-In Verification)

```mermaid
flowchart TD
    A(["Patient Arrives / Opens Portal"]) --> B{"Has Account Session?"}
    B -- No --> C["Enter Indian Mobile Number (+91)"]
    C --> D["Validate Cooldown & Rate Limits"]
    D --> E["Hash OTP via HMAC-SHA256 & Save Challenge"]
    E --> F["Dispatch OTP via WhatsApp Cloud / MSG91 Fallback"]
    F --> G["Verify OTP (Timing-Safe) + Record DPDP Consent"]
    B -- Yes --> H["Display v2 Signed QR Pass"]
    G --> H
    H --> I["Receptionist Scans via Camera / Image Upload / CQ-Ref"]
    I --> J["Backend Verifies HMAC Signature & Expiration"]
    J --> K{"Valid & Not Expired?"}
    K -- No --> L["Return 400 QR_INVALID / 410 QR_EXPIRED"]
    K -- Yes --> M{"Clinic Matches & Status == booked?"}
    M -- "Wrong Clinic" --> N["Return 403 WRONG_CLINIC"]
    M -- "Already Checked In" --> O["Return 409 ALREADY_CHECKED_IN"]
    M -- "Valid booked" --> P["TX: Mark checked_in, Allocate / Keep Token, Record queue_events & audit_logs"]
    P --> Q["Broadcast queue:updated + token:updated + board:updated"]
```

---

## 18. Sequence Diagram (Concurrent Slot Booking & Live Queue Update)

```mermaid
sequenceDiagram
    actor P as Patient Browser
    participant API as Express 5 API
    participant Redis as Redis 7
    participant DB as PostgreSQL 16
    participant Bull as BullMQ + Meta/MSG91
    actor Staff as Staff Dashboard

    P->>API: POST /slots/hold (doctorId, slotStart)
    API->>Redis: SET hold:{doctorId}:{slot} userId EX 120 NX
    P->>API: POST /appointments (Idempotency-Key)
    API->>DB: BEGIN SERIALIZABLE TX
    DB->>DB: Validate DoctorDay, Schedule & one_booking_per_slot
    DB->>DB: allocateNextToken (INSERT ON CONFLICT DO UPDATE)
    DB->>DB: Sign v2 HMAC QR + Insert notification_outbox + audit_logs
    DB-->>API: COMMIT
    API->>Redis: Release hold key
    API->>Bull: Enqueue confirmation & reminders
    API-->>P: 201 Created (appointment, tokenNo, qrToken)
    API-->>Staff: Socket.io queue:updated (eventSeq++)
    Bull->>P: WhatsApp Cloud Template Notification
```

---

## 19. Class / Domain Module Diagram

```mermaid
classDiagram
    class AuthModule {
        +requestPatientOtp(phone)
        +verifyPatientOtp(input, meta)
        +loginStaff(email, password, meta)
        +refreshAuthSession(refreshToken, meta)
        +deleteMyPatientData(patientId)
    }
    class BookingModule {
        +acquireSlotHold(doctorId, slotStart, userId)
        +bookAppointment(patientId, input)
        +rescheduleAppointment(actorId, apptId, newSlot)
        +cancelAppointment(actorId, role, apptId)
    }
    class QueueModule {
        +getDoctorTodayQueue(clinicId, doctorId)
        +checkInByQrOrRef(clinicId, actorId, code)
        +callNextPatient(clinicId, actorId, doctorId)
        +updateDoctorDayRoomLabel(...)
        +createShiftHandover(...)
    }
    class ScheduleDoctorsModule {
        +reassignDoctorAppointments(clinicId, actorId, sourceId, input)
        +applyBulkHolidayClosure(...)
        +saveDoctorScheduleDraft(...)
        +publishDoctorScheduleDraft(...)
        +updateScheduleExceptionApproval(...)
    }
    class SlotsFairnessEngine {
        +sliceRangesIntoSlots(...)
        +getPublicDoctorSlots(...)
        +selectNextPatient(appointments, policy)
        +estimateWaitTime(...)
    }

    BookingModule --> SlotsFairnessEngine : consumes
    QueueModule --> SlotsFairnessEngine : selects next & computes MAE wait
    ScheduleDoctorsModule --> QueueModule : broadcasts after reassign
```

---

## 20. Component Architecture Diagram

```mermaid
flowchart LR
    subgraph Client_PWA["apps/web (React 19 + Vite PWA)"]
        PatientUI["Patient Booking, SlotGrid, QrPassCard, LiveToken, MyAppointments"]
        StaffUI["QueueBoard, QrCheckInDialog, ShiftHandover, AnalyticsPage"]
        AdminUI["DoctorsPage, ScheduleEditor, LeaveCalendar, ClinicSettingsPage, SystemAdminPage"]
    end

    subgraph Shared["packages/shared"]
        Zod["Zod Schemas & Constants (ROLES, STAFF_PERMISSIONS)"]
        Fairness["Fairness & Phone Normalization Utils"]
    end

    subgraph API["apps/api (Node + Express 5)"]
        MW["auth, requireRole, requirePermission, rateLimit, validate"]
        Services["Auth, Booking, Queue, Waitlist, Schedules, Analytics, SystemHealth"]
        RT["Socket.io Server + Redis Pub/Sub Adapter"]
        Worker["BullMQ Recovery + Notification Workers"]
    end

    subgraph Infra["Stateful Infrastructure"]
        PG[("PostgreSQL 16 + Prisma ORM")]
        RD[("Redis 7")]
        Ext["Meta WhatsApp Cloud v21 & MSG91 SMS"]
    end

    PatientUI --> API
    StaffUI --> API
    AdminUI --> API
    Client_PWA -. imports .- Shared
    API -. imports .- Shared
    API --> PG
    API --> RD
    Worker --> PG
    Worker --> RD
    Worker --> Ext
```

---

## 21. Deployment Architecture Diagram

```mermaid
flowchart TB
    Browser["Mobile Patient Browser / Clinic Desktop / TV Kiosk"] -->|HTTPS + WSS| Edge["Reverse Proxy / TLS Termination"]
    Edge -->|Static PWA Bundle + Service Worker| WebDist["apps/web (Vite dist / CDN)"]
    Edge -->|REST JSON + Socket.io| ApiNode["apps/api Node.js Container (Port 4000)"]
    ApiNode -->|Pooled TCP 5432| PgContainer[("PostgreSQL 16 Container + Daily WAL / pg_dump")]
    ApiNode -->|TCP 6379| RedisContainer[("Redis 7 Container")]
    WorkerNode["apps/api BullMQ Worker Container (dev:worker)"] --> PgContainer
    WorkerNode --> RedisContainer
    WorkerNode -->|HTTPS Graph API / REST| WhatsApp["Meta WhatsApp Cloud & MSG91 Gateways"]
```

---

## 22. Context & Level-1 Data Flow Diagram (DFD)

```mermaid
flowchart LR
    Patient["Patient"] -->|Mobile #, Slot Pick, Feedback| P1(("1. Auth & Consent"))
    Patient -->|Booking Request| P2(("2. Slot & Waitlist Engine"))
    P1 -->|Challenge Hash| D1[("D1: otp_challenges / user_sessions")]
    P2 -->|Atomic Token & Slot Write| D2[("D2: appointments / doctor_days / waitlist")]
    P2 -->|Outbox Record| P4(("4. Notification Dispatcher"))
    Reception["Receptionist / Doctor / Admin"] -->|QR Token, Check-In, Call Next, Handover| P3(("3. Live Queue & Operations"))
    P3 -->|Reads & Updates| D2
    P3 -->|Immutable Entries| D3[("D3: queue_events / audit_logs / shift_handovers")]
    P3 -->|Live Socket Push| TVBoard["Waiting Room TV & Patient LiveToken"]
    P4 -->|Template Dispatch| ExtGW["Meta WhatsApp Cloud / MSG91"]
```
