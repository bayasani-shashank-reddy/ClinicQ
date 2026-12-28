const uuidParam = (name: string, description: string) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', format: 'uuid' },
});

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'ClinicQ API',
    version: '1.0.0',
    description: 'Clinic queue, slot booking, live token tracking, and reminder platform API (V1).',
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
  },
  paths: {
    '/health': {
      get: { summary: 'Liveness probe', responses: { '200': { description: 'OK' } } },
    },
    '/ready': {
      get: {
        summary: 'Readiness probe (PostgreSQL + Redis)',
        responses: {
          '200': { description: 'Ready (with redis: ok or degraded)' },
        },
      },
    },
    '/auth/otp/request': {
      post: {
        summary: 'Send patient OTP via BullMQ messaging worker',
        responses: {
          '200': { description: 'OTP queued' },
          '429': { description: 'Rate limit exceeded' },
          '503': { description: 'OTP service unavailable' },
        },
      },
    },
    '/auth/otp/verify': {
      post: {
        summary: 'Verify patient OTP and accept DPDP consent',
        responses: {
          '200': { description: 'JWT issued' },
          '401': { description: 'Invalid or expired OTP' },
          '422': { description: 'Onboarding name & DPDP consent required' },
          '429': { description: 'Maximum OTP attempts exceeded' },
        },
      },
    },
    '/auth/login': {
      post: {
        summary: 'Staff email/password login',
        responses: {
          '200': { description: 'JWT issued' },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/auth/refresh': {
      post: {
        summary: 'Rotate httpOnly refresh cookie and issue access token',
        responses: {
          '200': { description: 'Token refreshed' },
          '401': { description: 'Missing, expired, or revoked refresh token' },
        },
      },
    },
    '/auth/logout': {
      post: {
        summary: 'Revoke active refresh session and clear httpOnly cookie',
        responses: { '204': { description: 'Logged out' } },
      },
    },
    '/auth/me': {
      get: {
        summary: 'Current user profile',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'User' },
          '401': { description: 'Unauthorized' },
        },
      },
      delete: {
        summary: 'DPDP Delete My Data anonymization',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Deleted' },
          '401': { description: 'Unauthorized' },
          '403': { description: 'Patient role required' },
        },
      },
    },
    '/clinics': {
      get: {
        summary: 'List clinics (public, zero PII)',
        responses: { '200': { description: 'Clinics' } },
      },
      post: {
        summary: 'Clinic onboarding & admin tenant provisioning',
        responses: {
          '201': { description: 'Clinic onboarded' },
          '409': { description: 'Already exists' },
        },
      },
    },
    '/clinics/{id}/doctors': {
      get: {
        summary: 'List active doctors in clinic (public)',
        parameters: [uuidParam('id', 'Clinic ID')],
        responses: {
          '200': { description: 'Doctors' },
          '404': { description: 'Clinic not found' },
        },
      },
    },
    '/doctors': {
      get: {
        summary: 'List all doctors for admin clinic',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Doctors' } },
      },
      post: {
        summary: 'Create doctor account and profile (admin)',
        security: [{ bearerAuth: [] }],
        responses: {
          '201': { description: 'Doctor created' },
          '409': { description: 'Duplicate email or phone' },
        },
      },
    },
    '/doctors/{id}': {
      patch: {
        summary: 'Update doctor profile or active status (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '200': { description: 'Doctor updated' },
          '404': { description: 'Doctor not found' },
        },
      },
      delete: {
        summary: 'Deactivate doctor (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '200': { description: 'Doctor deactivated' },
          '404': { description: 'Doctor not found' },
        },
      },
    },
    '/doctors/{id}/schedule': {
      get: {
        summary: 'Get weekly schedule and date exceptions for doctor (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '200': { description: 'Doctor schedule and exceptions' },
          '404': { description: 'Doctor not found' },
        },
      },
      put: {
        summary: 'Replace weekly schedule ranges for doctor (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '200': { description: 'Schedule replaced' },
          '400': { description: 'Invalid or overlapping ranges' },
          '404': { description: 'Doctor not found' },
        },
      },
    },
    '/doctors/{id}/exceptions': {
      post: {
        summary: 'Upsert leave or custom-hours exception for doctor date (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '201': { description: 'Schedule exception saved' },
          '404': { description: 'Doctor not found' },
        },
      },
    },
    '/doctors/{id}/exceptions/{exceptionId}': {
      delete: {
        summary: 'Delete schedule exception for doctor (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [
          uuidParam('id', 'Doctor ID'),
          uuidParam('exceptionId', 'Schedule Exception ID'),
        ],
        responses: {
          '200': { description: 'Schedule exception deleted' },
          '404': { description: 'Doctor or exception not found' },
        },
      },
    },
    '/doctors/{id}/slots': {
      get: {
        summary:
          'Generate available slots for a date in clinic timezone (optional bearer auth reveals caller holds)',
        security: [{}, { bearerAuth: [] }],
        parameters: [
          uuidParam('id', 'Doctor ID'),
          {
            name: 'date',
            in: 'query',
            required: true,
            description: 'Clinic visit date (YYYY-MM-DD)',
            schema: { type: 'string', example: '2026-11-25' },
          },
        ],
        responses: { '200': { description: 'Slots' } },
      },
    },
    '/slots/hold': {
      post: {
        summary: 'Acquire 2-min Redis soft hold',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Held' }, '409': { description: 'Slot held or taken' } },
      },
      delete: {
        summary: 'Release Redis soft hold',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Released' } },
      },
    },
    '/appointments': {
      post: {
        summary: 'Idempotent atomic slot booking',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Idempotent replay' },
          '201': { description: 'Booked' },
          '409': { description: 'Slot taken' },
        },
      },
    },
    '/appointments/mine': {
      get: {
        summary: 'Patient upcoming and past bookings',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Bookings' } },
      },
    },
    '/appointments/{id}/cancel': {
      patch: {
        summary: 'Cancel appointment (60m patient cut-off)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Appointment ID')],
        responses: {
          '200': { description: 'Cancelled' },
          '409': { description: 'Cut-off exceeded or invalid transition' },
        },
      },
    },
    '/appointments/{id}/reschedule': {
      patch: {
        summary: 'Atomic cancel + rebook (60m patient cut-off)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Appointment ID')],
        responses: {
          '200': { description: 'Rescheduled' },
          '409': { description: 'Slot taken, cut-off exceeded, or invalid transition' },
        },
      },
    },
    '/queue/mine': {
      get: {
        summary: 'Patient live token, patients ahead, and wait-time range',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'appointmentId',
            in: 'query',
            required: false,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: { '200': { description: 'Queue snapshot' } },
      },
    },
    '/queue/doctor/{id}/today': {
      get: {
        summary: "Doctor's clinic-scoped queue for today",
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Today queue' } },
      },
    },
    '/queue/{appointmentId}/check-in': {
      post: {
        summary: 'Check in arrived patient',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('appointmentId', 'Appointment ID')],
        responses: { '200': { description: 'Checked in' } },
      },
    },
    '/queue/doctor/{id}/call-next': {
      post: {
        summary: 'Call next checked-in patient into consultation',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'In consultation' } },
      },
    },
    '/queue/{appointmentId}/complete': {
      post: {
        summary: 'Complete current consultation',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('appointmentId', 'Appointment ID')],
        responses: { '200': { description: 'Completed' } },
      },
    },
    '/queue/{appointmentId}/no-show': {
      post: {
        summary: 'Mark booked or checked-in patient as no-show',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('appointmentId', 'Appointment ID')],
        responses: { '200': { description: 'No-show' } },
      },
    },
    '/queue/doctor/{id}/pause': {
      post: {
        summary: 'Pause doctor queue with optional delay alert',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Paused' } },
      },
    },
    '/queue/doctor/{id}/resume': {
      post: {
        summary: 'Resume doctor queue',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Resumed' } },
      },
    },
    '/walk-ins/preview': {
      get: {
        summary: 'Preview next available slot or overflow token for a walk-in patient',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'doctorId',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': { description: 'Walk-in slot preview' },
          '404': { description: 'Doctor not found' },
        },
      },
    },
    '/walk-ins': {
      post: {
        summary: 'Add walk-in patient to next free slot or overflow token',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Walk-in added' } },
      },
    },
    '/board/{clinicSlug}': {
      get: {
        summary: 'Public tokens-only waiting-room display',
        parameters: [
          {
            name: 'clinicSlug',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: { '200': { description: 'Token board' } },
      },
    },
    '/webhooks/whatsapp': {
      get: {
        summary: 'Meta WhatsApp webhook verification challenge',
        parameters: [
          { name: 'hub.mode', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'hub.verify_token', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'hub.challenge', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Challenge accepted' },
          '403': { description: 'Invalid webhook verify token' },
        },
      },
      post: {
        summary: 'Meta WhatsApp delivery & STOP opt-out webhook (HMAC verified)',
        responses: {
          '200': { description: 'Processed' },
          '401': { description: 'Invalid HMAC signature' },
        },
      },
    },
    '/webhooks/sms': {
      post: {
        summary:
          'MSG91 SMS delivery & STOP opt-out webhook (verified via x-webhook-secret or x-clinicq-signature when SMS_WEBHOOK_SECRET is configured)',
        responses: {
          '200': { description: 'Processed' },
          '401': { description: 'Missing or invalid SMS webhook secret/signature' },
        },
      },
    },
    '/auth/sessions': {
      get: {
        summary: 'List active and recent login sessions for authenticated user',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Sessions' } },
      },
    },
    '/auth/sessions/{id}': {
      delete: {
        summary: 'Revoke a specific refresh session',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Session ID')],
        responses: { '200': { description: 'Revoked' } },
      },
    },
    '/auth/me/export': {
      get: {
        summary: 'DPDP patient personal data portability export (JSON)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Patient export bundle' } },
      },
    },
    '/appointments/{id}/pass': {
      get: {
        summary: 'Retrieve signed QR pass & reference code for appointment',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Appointment ID')],
        responses: { '200': { description: 'Signed QR pass' } },
      },
    },
    '/appointments/lookup': {
      get: {
        summary: 'Lookup appointment by reference code (CQ-XXXXXX)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Appointment details' } },
      },
    },
    '/queue/check-in-by-code': {
      post: {
        summary: 'Check in patient using signed QR pass or reference code',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Checked in' },
          '401': { description: 'Invalid QR token' },
        },
      },
    },
    '/queue/{appointmentId}/override': {
      post: {
        summary: 'Authorized priority queue override with mandatory audit reason',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('appointmentId', 'Appointment ID')],
        responses: { '200': { description: 'Priority overridden' } },
      },
    },
    '/queue/doctor/{id}/timeline': {
      get: {
        summary: 'Immutable chronological queue event timeline for doctor today',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Timeline events' } },
      },
    },
    '/services': {
      get: {
        summary: 'List consultation services for staff clinic',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Clinic services' } },
      },
      post: {
        summary: 'Create clinic consultation service (admin)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/clinics/me': {
      get: {
        summary: 'Get authenticated staff clinic profile and settings',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Clinic profile' } },
      },
      patch: {
        summary: 'Update clinic profile and queue settings (admin)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Updated clinic profile' } },
      },
    },
    '/staff': {
      get: {
        summary: 'List clinic staff (receptionist/admin)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Staff members' } },
      },
      post: {
        summary: 'Invite/create receptionist or admin account (admin)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Created staff member' } },
      },
    },
    '/staff/{id}': {
      patch: {
        summary: 'Update staff member role, name, or active state (admin)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Staff User ID')],
        responses: { '200': { description: 'Updated staff member' } },
      },
    },
    '/waitlist': {
      post: {
        summary: 'Join doctor date waitlist (patient)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Waitlist entry created' } },
      },
    },
    '/waitlist/{id}/accept': {
      post: {
        summary: 'Accept timed waitlist slot offer',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Waitlist Entry ID')],
        responses: { '201': { description: 'Booked' }, '410': { description: 'Offer expired' } },
      },
    },
    '/notifications/mine': {
      get: {
        summary: 'Patient notification centre feed',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Notifications' } },
      },
    },
    '/notifications/dlq': {
      get: {
        summary: 'List dead-lettered failed notifications for clinic (admin)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'DLQ items' } },
      },
    },
    '/analytics/clinic': {
      get: {
        summary: 'Clinic performance, peak-hour heatmap, no-show, utilization & wait MAE metrics',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Analytics report' } },
      },
    },
    '/analytics/clinic/export': {
      get: {
        summary: 'Export clinic analytics report as CSV',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'CSV file' } },
      },
    },
    '/feedback': {
      post: {
        summary: 'Submit post-visit patient rating',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Feedback recorded' } },
      },
    },
    '/admin/system-health': {
      get: {
        summary:
          'Operational health, outbox/DLQ backlog & audit hash-chain status (admin / system_admin)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'System health snapshot' } },
      },
    },
    '/admin/platform/overview': {
      get: {
        summary: 'Cross-clinic platform telemetry summary (system_admin only)',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Platform overview' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/admin/platform/clinics': {
      get: {
        summary: 'List all clinics on the ClinicQ platform (system_admin only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Platform clinics' } },
      },
    },
    '/admin/platform/users': {
      get: {
        summary: 'List platform staff & operators across clinics (system_admin only)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Platform users' } },
      },
    },
    '/doctors/{id}/reassign': {
      post: {
        summary: 'Atomically reassign active appointments on a date to a substitute doctor (FR-28)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Source Doctor ID')],
        responses: {
          '200': { description: 'Reassigned count' },
          '409': { description: 'Schedule slot conflict' },
        },
      },
    },
    '/doctors/bulk-exceptions': {
      post: {
        summary: 'Apply bulk clinic holiday closure across doctors and dates (FR-58)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Closure summary' } },
      },
    },
    '/doctors/{id}/schedule/draft': {
      post: {
        summary: 'Save draft schedule changes without modifying live slots (FR-26)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Draft saved' } },
      },
    },
    '/doctors/{id}/schedule/publish': {
      post: {
        summary: 'Validate against active bookings and publish saved schedule draft (FR-26)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: {
          '200': { description: 'Schedule published' },
          '409': { description: 'Booking conflict' },
        },
      },
    },
    '/doctors/{id}/exceptions/{exceptionId}/approval': {
      patch: {
        summary: 'Approve or reject a doctor leave request (FR-59)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID'), uuidParam('exceptionId', 'Exception ID')],
        responses: { '200': { description: 'Updated leave request' } },
      },
    },
    '/queue/doctor/{id}/room': {
      patch: {
        summary: 'Assign or update consultation room label for a doctor/day (FR-47)',
        security: [{ bearerAuth: [] }],
        parameters: [uuidParam('id', 'Doctor ID')],
        responses: { '200': { description: 'Room updated' } },
      },
    },
    '/queue/handover': {
      get: {
        summary: 'List receptionist shift handover notes (FR-56)',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Handover list' } },
      },
      post: {
        summary: 'Record a shift handover log entry with queue count snapshot (FR-56)',
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Handover created' } },
      },
    },
  },
};
