import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Active (non-cancelled) appointment statuses for MongoDB partial unique index.
 * MongoDB partialFilterExpression does not support $ne, so we explicitly list all active statuses.
 */
export const ACTIVE_APPOINTMENT_STATUSES = [
  'booked',
  'checked_in',
  'in_consultation',
  'completed',
  'no_show',
] as const;

interface IndexSpec {
  collection: string;
  name: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export const CRITICAL_MONGO_INDEXES: IndexSpec[] = [
  {
    collection: 'appointments',
    name: 'one_booking_per_slot',
    key: { doctor_id: 1, slot_start: 1 },
    unique: true,
    partialFilterExpression: {
      status: { $in: [...ACTIVE_APPOINTMENT_STATUSES] },
    },
  },
  {
    collection: 'appointments',
    name: 'one_booking_per_request',
    key: { patient_id: 1, idempotency_key: 1 },
    unique: true,
  },
  {
    collection: 'appointments',
    name: 'one_token_per_doctor_day',
    key: { doctor_id: 1, visit_date: 1, token_no: 1 },
    unique: true,
  },
  {
    collection: 'appointments',
    name: 'appointments_doctor_visit_status_idx',
    key: { doctor_id: 1, visit_date: 1, status: 1, token_no: 1 },
  },
  {
    collection: 'appointments',
    name: 'appointments_ref_code_unique_partial',
    key: { ref_code: 1 },
    unique: true,
    // BSON type bracketing: $gt: '' matches only non-empty strings (excludes null/missing)
    // and avoids Prisma's reserved '$type' JSON protocol tag during listIndexes verification.
    partialFilterExpression: { ref_code: { $gt: '' } },
  },
  {
    collection: 'users',
    name: 'users_email_unique_partial',
    key: { email: 1 },
    unique: true,
    partialFilterExpression: { email: { $gt: '' } },
  },
  {
    collection: 'notifications',
    name: 'notifications_outbox_id_unique_partial',
    key: { outbox_id: 1 },
    unique: true,
    partialFilterExpression: { outbox_id: { $gt: '' } },
  },
  {
    collection: 'notifications',
    name: 'notifications_status_scheduled_idx',
    key: { status: 1, scheduled_for: 1 },
  },
  {
    collection: 'audit_logs',
    name: 'audit_logs_clinic_created_idx',
    key: { clinic_id: 1, created_at: -1 },
  },
  {
    collection: 'audit_logs',
    name: 'audit_logs_clinic_seq_unique',
    key: { clinic_id: 1, seq: 1 },
    unique: true,
    partialFilterExpression: { seq: { $gt: 0 } },
  },
  {
    collection: 'doctor_days',
    name: 'doctor_days_doctor_visit_unique',
    key: { doctor_id: 1, visit_date: 1 },
    unique: true,
  },
  {
    collection: 'webhook_events',
    name: 'webhook_events_provider_key_unique',
    key: { provider: 1, event_key: 1 },
    unique: true,
  },
];

interface ListIndexesResponse {
  cursor?: {
    firstBatch?: Array<{
      name: string;
      unique?: boolean;
      key?: Record<string, number>;
      partialFilterExpression?: Record<string, unknown>;
    }>;
  };
}

export async function ensureMongoIndexes(client: PrismaClient): Promise<void> {
  // Group indexes by collection to issue one createIndexes command per collection
  const byCollection = new Map<string, IndexSpec[]>();
  for (const spec of CRITICAL_MONGO_INDEXES) {
    const list = byCollection.get(spec.collection) ?? [];
    list.push(spec);
    byCollection.set(spec.collection, list);
  }

  for (const [collection, specs] of byCollection.entries()) {
    // Ensure collection exists before creating/verifying indexes
    await client
      .$runCommandRaw({ create: collection })
      .catch(() => undefined);

    const indexes = specs.map((spec) => {
      const def: Record<string, unknown> = {
        key: spec.key,
        name: spec.name,
      };
      if (spec.unique) def.unique = true;
      if (spec.partialFilterExpression) def.partialFilterExpression = spec.partialFilterExpression;
      return def;
    });

    await client.$runCommandRaw({
      createIndexes: collection,
      indexes,
    } as Prisma.InputJsonObject);
  }
}

export async function verifyMongoIndexes(client: PrismaClient): Promise<string[]> {
  const verified: string[] = [];
  const collections = [...new Set(CRITICAL_MONGO_INDEXES.map((i) => i.collection))];

  for (const collection of collections) {
    const res = (await client.$runCommandRaw({
      listIndexes: collection,
    })) as unknown as ListIndexesResponse;

    const existing = new Map((res.cursor?.firstBatch ?? []).map((idx) => [idx.name, idx]));
    for (const spec of CRITICAL_MONGO_INDEXES.filter((i) => i.collection === collection)) {
      const found = existing.get(spec.name);
      if (!found) {
        throw new Error(`Missing required MongoDB index "${spec.name}" on "${collection}"`);
      }
      if (spec.unique && !found.unique) {
        throw new Error(`MongoDB index "${spec.name}" on "${collection}" is not unique`);
      }
      if (spec.partialFilterExpression) {
        const expected = JSON.stringify(spec.partialFilterExpression);
        const actual = JSON.stringify(found.partialFilterExpression ?? {});
        if (expected !== actual) {
          throw new Error(
            `MongoDB index "${spec.name}" partialFilterExpression mismatch: expected ${expected}, got ${actual}`,
          );
        }
      }
      verified.push(`${collection}.${spec.name}`);
    }
  }

  return verified;
}
