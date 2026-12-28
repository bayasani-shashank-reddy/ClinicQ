import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.API_URL || 'http://localhost:4000';
const CLINIC_ID = __ENV.CLINIC_ID || '';
const DOCTOR_ID = __ENV.DOCTOR_ID || '';
const SLOT_DATE = __ENV.SLOT_DATE || '';
const TARGET_SLOT = __ENV.TARGET_SLOT || '';
const PATIENT_TOKENS = (__ENV.PATIENT_TOKENS || '').split(',').filter(Boolean);

const browseTrend = new Trend('browse_slots_duration');
const bookTrend = new Trend('book_slot_duration');

export const options = {
  scenarios: {
    browse_slots: {
      executor: 'constant-vus',
      vus: 200,
      duration: '15s',
      exec: 'browseSlots',
    },
    book_race: {
      executor: 'per-vu-iterations',
      vus: 50,
      iterations: 1,
      maxDuration: '15s',
      startTime: '2s',
      exec: 'bookConcurrentSlot',
    },
  },
  thresholds: {
    browse_slots_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
  },
};

export function browseSlots() {
  const res = http.get(`${BASE_URL}/doctors/${DOCTOR_ID}/slots?date=${SLOT_DATE}`);
  browseTrend.add(res.timings.duration);
  check(res, {
    'slots status is 200': (r) => r.status === 200,
  });

  if (CLINIC_ID) {
    http.get(`${BASE_URL}/clinics/${CLINIC_ID}/doctors`);
  }
  sleep(0.1);
}

export function bookConcurrentSlot() {
  const idx = (__VU - 1) % PATIENT_TOKENS.length;
  const token = PATIENT_TOKENS[idx];
  const res = http.post(
    `${BASE_URL}/appointments`,
    JSON.stringify({
      doctorId: DOCTOR_ID,
      slotStart: TARGET_SLOT,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': `k6-vu-${__VU}-${Date.now()}`,
      },
    },
  );
  bookTrend.add(res.timings.duration);
  check(res, {
    'booking returns 201 or 409': (r) => r.status === 201 || r.status === 409,
  });
}
