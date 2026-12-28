import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/config/db.js';
import { ensureMongoIndexes } from '../src/config/mongoIndexes.js';
import { formatVisitDateInTimezone, toDbDate } from '../src/utils/timezone.js';

async function runExplainBenchmark(): Promise<void> {
  await ensureMongoIndexes(prisma);
  const doctor = await prisma.doctor.findFirst({
    include: { clinic: true },
  });
  const patient = await prisma.user.findFirst({ where: { role: 'patient' } });
  if (!doctor || !patient) {
    throw new Error('Seed data missing. Run prisma/seed.ts first.');
  }

  const todayStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const todayDate = toDbDate(todayStr);

  // Insert 10,000 synthetic cancelled appointments across 100 days to observe planner index selection
  const rows = Array.from({ length: 10_000 }, (_, i) => {
    const dayOffset = (i % 100) - 50;
    const d = new Date(todayDate.getTime() + dayOffset * 86_400_000);
    const start = new Date(d.getTime() + (4 + (i % 8)) * 3_600_000 + (i % 4) * 900_000);
    return {
      clinicId: doctor.clinicId,
      doctorId: doctor.id,
      patientId: patient.id,
      visitDate: d,
      slotStart: start,
      slotEnd: new Date(start.getTime() + 15 * 60_000),
      tokenNo: (i % 32) + 1,
      status: 'cancelled' as const,
      source: 'online' as const,
      idempotencyKey: `bench-${i}-${crypto.randomUUID()}`,
    };
  });

  await prisma.appointment.createMany({ data: rows });

  try {
    const explainRes = await prisma.$runCommandRaw({
      explain: {
        find: 'appointments',
        filter: {
          doctor_id: doctor.id,
          visit_date: { $date: todayDate.toISOString() },
          status: { $in: ['booked', 'checked_in', 'in_consultation'] },
        },
        sort: { token_no: 1 },
      },
      verbosity: 'executionStats',
    } as Prisma.InputJsonObject);

    console.info('=== MONGODB EXPLAIN EXECUTION STATS ===');
    console.info(JSON.stringify(explainRes, null, 2));
  } finally {
    await prisma.appointment.deleteMany({
      where: { idempotencyKey: { startsWith: 'bench-' } },
    });
  }
}

runExplainBenchmark()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
