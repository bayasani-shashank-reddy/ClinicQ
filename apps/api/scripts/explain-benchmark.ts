import crypto from 'node:crypto';
import { prisma } from '../src/config/db.js';
import { formatVisitDateInTimezone, toDbDate } from '../src/utils/timezone.js';

async function runExplainBenchmark(): Promise<void> {
  const doctor = await prisma.doctor.findFirst({
    include: { clinic: true },
  });
  const patient = await prisma.user.findFirst({ where: { role: 'patient' } });
  if (!doctor || !patient) {
    throw new Error('Seed data missing. Run prisma/seed.ts first.');
  }

  const todayStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const todayDate = toDbDate(todayStr);

  // Insert 10,000 synthetic appointments across 100 days to observe planner index selection cleanly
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
  await prisma.$executeRawUnsafe('ANALYZE appointments;');

  const query = `
    SELECT id, token_no, status, slot_start
    FROM appointments
    WHERE doctor_id = '${doctor.id}'::uuid
      AND visit_date = '${todayStr}'::date
      AND status IN ('booked', 'checked_in', 'in_consultation')
    ORDER BY token_no ASC
  `;

  try {
    await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS appointments_doctor_visit_status_idx;');
    await prisma.$executeRawUnsafe('ANALYZE appointments;');
    const beforePlan = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
      `EXPLAIN (ANALYZE, BUFFERS) ${query}`,
    );

    await prisma.$executeRawUnsafe(
      'CREATE INDEX appointments_doctor_visit_status_idx ON appointments (doctor_id, visit_date, status, token_no);',
    );
    await prisma.$executeRawUnsafe('ANALYZE appointments;');
    const afterPlan = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
      `EXPLAIN (ANALYZE, BUFFERS) ${query}`,
    );

    console.info('=== EXPLAIN ANALYZE BEFORE INDEX ===');
    for (const row of beforePlan) console.info(row['QUERY PLAN']);
    console.info('=== EXPLAIN ANALYZE AFTER INDEX ===');
    for (const row of afterPlan) console.info(row['QUERY PLAN']);
  } finally {
    await prisma.appointment.deleteMany({
      where: { idempotencyKey: { startsWith: 'bench-' } },
    });
    await prisma.$executeRawUnsafe('ANALYZE appointments;');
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
