import type { Prisma } from '@prisma/client';

/**
 * Atomically allocates the next monotonic daily token number per (doctorId, visitDate)
 * using PostgreSQL INSERT ... ON CONFLICT DO UPDATE row locking on `doctor_days`.
 * Safe against concurrent multi-slot online bookings, reschedules, and walk-ins.
 */
export async function allocateNextToken(
  tx: Prisma.TransactionClient,
  doctorId: string,
  visitDate: Date,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ next_token_no: number }>>`
    INSERT INTO "doctor_days" ("doctor_id", "visit_date", "queue_status", "next_token_no", "updated_at")
    VALUES (
      ${doctorId}::uuid,
      ${visitDate}::date,
      'open',
      COALESCE((SELECT MAX("token_no") FROM "appointments" WHERE "doctor_id" = ${doctorId}::uuid AND "visit_date" = ${visitDate}::date), 0) + 1,
      NOW()
    )
    ON CONFLICT ("doctor_id", "visit_date") DO UPDATE
    SET
      "next_token_no" = GREATEST(
        "doctor_days"."next_token_no",
        COALESCE((SELECT MAX("token_no") FROM "appointments" WHERE "doctor_id" = ${doctorId}::uuid AND "visit_date" = ${visitDate}::date), 0)
      ) + 1,
      "updated_at" = NOW()
    RETURNING "next_token_no";
  `;

  return rows[0]!.next_token_no;
}

/**
 * Atomically increments `doctor_days.event_seq` inside the active transaction and appends
 * an immutable timeline entry to `queue_events` for WebSocket ordering & queue auditability.
 */
export async function recordQueueEvent(
  tx: Prisma.TransactionClient,
  input: {
    clinicId: string;
    doctorId: string;
    visitDate: Date;
    appointmentId?: string | null;
    actorUserId?: string | null;
    eventType: string;
    reasonCode?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<number> {
  const seqRows = await tx.$queryRaw<Array<{ event_seq: bigint }>>`
    INSERT INTO "doctor_days" ("doctor_id", "visit_date", "queue_status", "event_seq", "updated_at")
    VALUES (${input.doctorId}::uuid, ${input.visitDate}::date, 'open', 1, NOW())
    ON CONFLICT ("doctor_id", "visit_date") DO UPDATE
    SET "event_seq" = "doctor_days"."event_seq" + 1, "updated_at" = NOW()
    RETURNING "event_seq";
  `;

  const eventSeq = seqRows[0]!.event_seq;

  await tx.queueEvent.create({
    data: {
      clinicId: input.clinicId,
      doctorId: input.doctorId,
      visitDate: input.visitDate,
      appointmentId: input.appointmentId ?? null,
      actorUserId: input.actorUserId ?? null,
      eventType: input.eventType,
      eventSeq,
      reasonCode: input.reasonCode ?? null,
      metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });

  return Number(eventSeq);
}
