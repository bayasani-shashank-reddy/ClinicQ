import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { ensureMongoIndexes, verifyMongoIndexes } from '../src/config/mongoIndexes.js';
import { formatVisitDateInTimezone, toDbDate, zonedWallTimeToUtc } from '../src/utils/timezone.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const prisma = new PrismaClient();

async function upsertUserByEmail(
  email: string,
  createData: Parameters<typeof prisma.user.create>[0]['data'],
  updateData: Parameters<typeof prisma.user.update>[0]['data'],
) {
  const existing = await prisma.user.findFirst({ where: { email } });
  if (existing) {
    return prisma.user.update({ where: { id: existing.id }, data: updateData });
  }
  return prisma.user.create({ data: createData });
}

async function resetAllCollections(): Promise<void> {
  await prisma.patientFeedback.deleteMany();
  await prisma.queueEvent.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.notificationOutbox.deleteMany();
  await prisma.webhookEvent.deleteMany();
  await prisma.notificationTemplate.deleteMany();
  await prisma.appointmentWaitlist.deleteMany();
  await prisma.appointment.deleteMany();
  await prisma.doctorDay.deleteMany();
  await prisma.scheduleException.deleteMany();
  await prisma.doctorSchedule.deleteMany();
  await prisma.clinicService.deleteMany();
  await prisma.doctor.deleteMany();
  await prisma.userSession.deleteMany();
  await prisma.otpChallenge.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.auditHead.deleteMany();
  await prisma.shiftHandover.deleteMany();
  await prisma.systemHealthEvent.deleteMany();
  await prisma.user.deleteMany();
  await prisma.clinic.deleteMany();
}

async function main(): Promise<void> {
  if (process.env.SEED_RESET === '1') {
    await resetAllCollections();
  }
  await ensureMongoIndexes(prisma);
  await verifyMongoIndexes(prisma);

  const tz = 'Asia/Kolkata';
  const rawSeedPassword = process.env.SEED_STAFF_PASSWORD?.trim();
  if (!rawSeedPassword && process.env.NODE_ENV === 'production') {
    throw new Error('SEED_STAFF_PASSWORD environment variable is required in production');
  }
  const passwordHash = await bcrypt.hash(rawSeedPassword || 'ClinicQ@123', 10);

  await upsertUserByEmail(
    'sysadmin@clinicq.in',
    {
      role: 'system_admin',
      name: 'Platform Operations Lead',
      phone: '+919000000000',
      email: 'sysadmin@clinicq.in',
      passwordHash,
      clinicId: null,
      consentAcceptedAt: new Date(),
    },
    {
      clinicId: null,
      passwordHash,
      role: 'system_admin',
      name: 'Platform Operations Lead',
    },
  );

  const clinic = await prisma.clinic.upsert({
    where: { slug: 'deccan-care-banjara-hills' },
    update: {
      name: 'Deccan Care Clinic',
      address: 'Road No. 12, Banjara Hills, Hyderabad, Telangana 500034',
      phone: '+914023351234',
      timezone: tz,
    },
    create: {
      name: 'Deccan Care Clinic',
      address: 'Road No. 12, Banjara Hills, Hyderabad, Telangana 500034',
      phone: '+914023351234',
      timezone: tz,
      slug: 'deccan-care-banjara-hills',
    },
  });

  await upsertUserByEmail(
    'admin@deccancare.in',
    {
      role: 'admin',
      name: 'Srinivas Rao',
      phone: '+919000000001',
      email: 'admin@deccancare.in',
      passwordHash,
      clinicId: clinic.id,
      consentAcceptedAt: new Date(),
    },
    { clinicId: clinic.id, passwordHash, role: 'admin', name: 'Srinivas Rao' },
  );

  await upsertUserByEmail(
    'reception@deccancare.in',
    {
      role: 'receptionist',
      name: 'Lakshmi Devi',
      phone: '+919000000002',
      email: 'reception@deccancare.in',
      passwordHash,
      clinicId: clinic.id,
      consentAcceptedAt: new Date(),
    },
    { clinicId: clinic.id, passwordHash, role: 'receptionist', name: 'Lakshmi Devi' },
  );

  const doctorConfigs = [
    {
      email: 'doctor@deccancare.in',
      phone: '+919000000003',
      name: 'Dr. Kavitha Reddy',
      specialization: 'General Physician',
      roomLabel: 'Room 101',
      slotMinutes: 15,
      avgConsultMinutes: 12,
      ranges: [
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '13:00' },
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '14:00', endTime: '23:50' },
      ],
    },
    {
      email: 'rajeshwar@deccancare.in',
      phone: '+919000000004',
      name: 'Dr. Rajeshwar Rao',
      specialization: 'Paediatrician',
      roomLabel: 'Room 102',
      slotMinutes: 20,
      avgConsultMinutes: 15,
      ranges: [
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '09:30', endTime: '13:30' },
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '15:00', endTime: '23:50' },
      ],
    },
    {
      email: 'ananya@deccancare.in',
      phone: '+919000000005',
      name: 'Dr. Ananya Sharma',
      specialization: 'Dentist',
      roomLabel: 'Room 103',
      slotMinutes: 15,
      avgConsultMinutes: 14,
      ranges: [
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '10:00', endTime: '13:00' },
        { weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: '14:30', endTime: '23:50' },
      ],
    },
  ];

  const doctors: Array<{ id: string; slotMinutes: number; avgConsultMinutes: number }> = [];

  for (const cfg of doctorConfigs) {
    const docUser = await upsertUserByEmail(
      cfg.email,
      {
        role: 'doctor',
        name: cfg.name,
        phone: cfg.phone,
        email: cfg.email,
        passwordHash,
        clinicId: clinic.id,
        consentAcceptedAt: new Date(),
      },
      { clinicId: clinic.id, passwordHash, role: 'doctor', name: cfg.name },
    );

    const doc = await prisma.doctor.upsert({
      where: { userId: docUser.id },
      update: {
        clinicId: clinic.id,
        specialization: cfg.specialization,
        roomLabel: cfg.roomLabel,
        slotMinutes: cfg.slotMinutes,
        avgConsultMinutes: cfg.avgConsultMinutes,
        isActive: true,
      },
      create: {
        clinicId: clinic.id,
        userId: docUser.id,
        specialization: cfg.specialization,
        roomLabel: cfg.roomLabel,
        slotMinutes: cfg.slotMinutes,
        avgConsultMinutes: cfg.avgConsultMinutes,
        isActive: true,
      },
    });

    await prisma.doctorSchedule.deleteMany({ where: { doctorId: doc.id } });
    const scheduleRows = cfg.ranges.flatMap((r) =>
      r.weekdays.map((weekday) => ({
        doctorId: doc.id,
        weekday,
        startTime: r.startTime,
        endTime: r.endTime,
      })),
    );
    await prisma.doctorSchedule.createMany({ data: scheduleRows });
    doctors.push({
      id: doc.id,
      slotMinutes: doc.slotMinutes,
      avgConsultMinutes: doc.avgConsultMinutes,
    });
  }

  const patientNames = [
    'Aarav Kumar',
    'Divya Nair',
    'Karthik Verma',
    'Meena Kumari',
    'Pranav Goud',
    'Sana Begum',
    'Rohit Sharma',
    'Deepika Patel',
    'Vikram Joshi',
    'Niharika Reddy',
  ];

  const patients: Array<{ id: string }> = [];
  for (let i = 0; i < patientNames.length; i += 1) {
    const phone = `+9198765432${String(i + 1).padStart(2, '0')}`;
    const p = await prisma.user.upsert({
      where: { phone },
      update: { name: patientNames[i]!, role: 'patient' },
      create: {
        role: 'patient',
        name: patientNames[i]!,
        phone,
        consentAcceptedAt: new Date(),
      },
    });
    patients.push({ id: p.id });
  }

  const existingCount = await prisma.appointment.count({ where: { clinicId: clinic.id } });
  if (existingCount === 0) {
    const now = new Date();
    const todayStr = formatVisitDateInTimezone(now, tz);
    const todayDbDate = toDbDate(todayStr);
    const syntheticDurations = [
      9, 11, 12, 14, 10, 13, 15, 11, 12, 10, 14, 13, 12, 9, 11, 12, 13, 11, 12, 10,
    ];

    for (let dIdx = 0; dIdx < doctors.length; dIdx += 1) {
      const doc = doctors[dIdx]!;
      for (let i = 0; i < 20; i += 1) {
        const daysAgo = Math.floor(i / 4) + 1;
        const pastDate = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
        const pastStr = formatVisitDateInTimezone(pastDate, tz);
        const hour = 9 + (i % 4);
        const slotStart = zonedWallTimeToUtc(pastStr, `${String(hour).padStart(2, '0')}:00`, tz);
        const slotEnd = new Date(slotStart.getTime() + doc.slotMinutes * 60_000);
        const durationMin = syntheticDurations[i % syntheticDurations.length]!;
        const consultStartedAt = slotStart;
        const consultEndedAt = new Date(consultStartedAt.getTime() + durationMin * 60_000);

        await prisma.appointment.create({
          data: {
            clinicId: clinic.id,
            doctorId: doc.id,
            patientId: patients[(i + dIdx) % patients.length]!.id,
            visitDate: toDbDate(pastStr),
            slotStart,
            slotEnd,
            tokenNo: (i % 4) * 4 + 1,
            status: 'completed',
            source: 'online',
            checkedInAt: new Date(slotStart.getTime() - 5 * 60_000),
            consultStartedAt,
            consultEndedAt,
            idempotencyKey: `seed-hist-${dIdx}-${i}-${crypto.randomUUID()}`,
          },
        });
      }
    }

    const primaryDoctor = doctors[0]!;
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowStr = formatVisitDateInTimezone(tomorrow, tz);

    await prisma.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: primaryDoctor.id, visitDate: todayDbDate } },
      create: {
        doctorId: primaryDoctor.id,
        visitDate: todayDbDate,
        nowServingToken: 2,
        nextTokenNo: 5,
        queueStatus: 'open',
      },
      update: { nowServingToken: 2, nextTokenNo: 5, queueStatus: 'open' },
    });

    const todaySamples = [
      { time: '09:00', tokenNo: 1, status: 'completed' as const, patientIdx: 0 },
      { time: '09:15', tokenNo: 2, status: 'in_consultation' as const, patientIdx: 1 },
      { time: '09:30', tokenNo: 3, status: 'checked_in' as const, patientIdx: 2 },
      { time: '09:45', tokenNo: 4, status: 'checked_in' as const, patientIdx: 3 },
      { time: '10:00', tokenNo: 5, status: 'booked' as const, patientIdx: 4 },
    ];

    for (const s of todaySamples) {
      const slotStart = zonedWallTimeToUtc(todayStr, s.time, tz);
      const slotEnd = new Date(slotStart.getTime() + primaryDoctor.slotMinutes * 60_000);
      await prisma.appointment.create({
        data: {
          clinicId: clinic.id,
          doctorId: primaryDoctor.id,
          patientId: patients[s.patientIdx]!.id,
          visitDate: todayDbDate,
          slotStart,
          slotEnd,
          tokenNo: s.tokenNo,
          status: s.status,
          source: 'online',
          checkedInAt: s.status === 'booked' ? null : new Date(slotStart.getTime() - 4 * 60_000),
          consultStartedAt:
            s.status === 'in_consultation' || s.status === 'completed' ? slotStart : null,
          consultEndedAt:
            s.status === 'completed' ? new Date(slotStart.getTime() + 11 * 60_000) : null,
          idempotencyKey: `seed-today-${s.tokenNo}`,
        },
      });
    }

    const tomorrowSlot = zonedWallTimeToUtc(tomorrowStr, '10:00', tz);
    await prisma.appointment.create({
      data: {
        clinicId: clinic.id,
        doctorId: primaryDoctor.id,
        patientId: patients[0]!.id,
        visitDate: toDbDate(tomorrowStr),
        slotStart: tomorrowSlot,
        slotEnd: new Date(tomorrowSlot.getTime() + primaryDoctor.slotMinutes * 60_000),
        tokenNo: 5,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'seed-tomorrow-1',
      },
    });
  }

  const serviceCount = await prisma.clinicService.count({ where: { clinicId: clinic.id } });
  if (serviceCount === 0) {
    await prisma.clinicService.createMany({
      data: [
        {
          clinicId: clinic.id,
          name: 'General OPD Consultation',
          description: 'Standard outpatient physician consultation',
          durationMinutes: 15,
          bufferMinutes: 0,
        },
        {
          clinicId: clinic.id,
          name: 'Paediatric Well-Child Visit',
          description: 'Growth tracking, nutrition & child health check',
          durationMinutes: 20,
          bufferMinutes: 5,
        },
        {
          clinicId: clinic.id,
          name: 'Dental Screening & Follow-up',
          description: 'Oral examination and follow-up review',
          durationMinutes: 15,
          bufferMinutes: 5,
        },
      ],
    });
  }

  console.info('Seed completed for Deccan Care Clinic (deccan-care-banjara-hills)');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
