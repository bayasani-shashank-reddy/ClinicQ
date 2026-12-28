import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { redis } from '../src/config/redis.js';
import { generateSlots } from '../src/modules/slots/service.js';
import { formatVisitDateInTimezone } from '../src/utils/timezone.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(__dirname, '../../..');

async function main(): Promise<void> {
  // Clean up any leftover process on port 4000 from earlier runs
  const clinic = await prisma.clinic.findFirst();
  const doctor = await prisma.doctor.findFirst({ where: { isActive: true } });
  if (!clinic || !doctor) throw new Error('Seed data missing');

  const patients = [];
  for (let i = 1; i <= 50; i += 1) {
    const phone = `+9198765432${String(i).padStart(2, '0')}`;
    const p = await prisma.user.upsert({
      where: { phone },
      update: {},
      create: {
        role: 'patient',
        name: `Load Patient ${i}`,
        phone,
        consentAcceptedAt: new Date(),
      },
    });
    patients.push(p);
  }

  const targetDate = formatVisitDateInTimezone(
    new Date(Date.now() + 6 * 86_400_000),
    clinic.timezone,
  );
  const slots = await generateSlots(prisma, doctor.id, targetDate);
  if (slots.length === 0) throw new Error(`No slots found on ${targetDate}`);
  const targetSlot = slots[0]!.slotStart.toISOString();

  const tokens = patients.map((p) =>
    jwt.sign(
      { sub: p.id, role: 'patient', clinicId: null, type: 'access' },
      env.JWT_ACCESS_SECRET,
      {
        expiresIn: '15m',
      },
    ),
  );

  // Prefer compiled JS for accurate benchmark throughput; fall back to tsx if dist is missing
  const compiledEntry = path.join(apiDir, 'dist', 'server.js');
  const serverArgs = fs.existsSync(compiledEntry)
    ? [compiledEntry]
    : ['--import', 'tsx', 'src/server.ts'];
  const baseDbUrl =
    process.env.DATABASE_URL ||
    'postgresql://clinicq:clinicq_dev_password@localhost:5432/clinicq?schema=public';
  const pooledDbUrl = baseDbUrl.includes('connection_limit')
    ? baseDbUrl
    : `${baseDbUrl}${baseDbUrl.includes('?') ? '&' : '?'}connection_limit=30&pool_timeout=20`;

  const apiProc = spawn('node', serverArgs, {
    cwd: apiDir,
    env: {
      ...process.env,
      DATABASE_URL: pooledDbUrl,
      PORT: '4000',
      LOG_LEVEL: 'silent',
      PUBLIC_RATE_LIMIT_MAX: '500000',
    },
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await fetch('http://127.0.0.1:4000/ready');
        if (res.ok) break;
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    // Warm up Prisma connection pool and schedule L1 cache before Docker k6 spike
    for (let i = 0; i < 3; i += 1) {
      await fetch(`http://127.0.0.1:4000/doctors/${doctor.id}/slots?date=${targetDate}`).catch(
        () => undefined,
      );
    }
    await new Promise((r) => setTimeout(r, 300));

    const k6Script = fs.readFileSync(path.join(rootDir, 'tests/load/k6-booking.js'), 'utf8');
    const dockerBin = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
    const res = spawnSync(
      dockerBin,
      [
        'run',
        '--rm',
        '--add-host=host.docker.internal:host-gateway',
        '-e',
        'API_URL=http://host.docker.internal:4000',
        '-e',
        `CLINIC_ID=${clinic.id}`,
        '-e',
        `DOCTOR_ID=${doctor.id}`,
        '-e',
        `SLOT_DATE=${targetDate}`,
        '-e',
        `TARGET_SLOT=${targetSlot}`,
        '-e',
        `PATIENT_TOKENS=${tokens.join(',')}`,
        '-i',
        'grafana/k6:latest',
        'run',
        '-',
      ],
      {
        input: k6Script,
        encoding: 'utf8',
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    );

    const bookedCount = await prisma.appointment.count({
      where: {
        doctorId: doctor.id,
        slotStart: new Date(targetSlot),
        status: { not: 'cancelled' },
      },
    });
    console.info(`Post-k6 active bookings for contested slot ${targetSlot}: ${bookedCount}`);

    if (res.status !== 0) {
      process.exitCode = res.status ?? 1;
    }
  } finally {
    if (apiProc.pid) {
      spawnSync('taskkill', ['/PID', String(apiProc.pid), '/T', '/F'], { stdio: 'ignore' });
    }
    await prisma.appointment.deleteMany({
      where: {
        doctorId: doctor.id,
        slotStart: new Date(targetSlot),
      },
    });
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });
