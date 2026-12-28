import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { prisma } from '../../src/config/db.js';
import { ensureMongoIndexes } from '../../src/config/mongoIndexes.js';
import { redis } from '../../src/config/redis.js';
import { invalidateClinicDoctorsCache } from '../../src/modules/clinics/service.js';
import { invalidateDoctorScheduleCache } from '../../src/modules/slots/service.js';
import { formatVisitDateInTimezone, toDbDate } from '../../src/utils/timezone.js';

let indexesInitialized = false;

export async function resetDatabaseAndRedis(): Promise<void> {
  invalidateClinicDoctorsCache();
  invalidateDoctorScheduleCache();
  if (!indexesInitialized) {
    await ensureMongoIndexes(prisma);
    indexesInitialized = true;
  }

  await Promise.all([
    prisma.shiftHandover.deleteMany(),
    prisma.systemHealthEvent.deleteMany(),
    prisma.patientFeedback.deleteMany(),
    prisma.notificationTemplate.deleteMany(),
    prisma.webhookEvent.deleteMany(),
    prisma.notificationOutbox.deleteMany(),
    prisma.queueEvent.deleteMany(),
    prisma.appointmentWaitlist.deleteMany(),
    prisma.otpChallenge.deleteMany(),
    prisma.userSession.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.auditHead.deleteMany(),
    prisma.notification.deleteMany(),
  ]);
  await prisma.appointment.deleteMany();
  await Promise.all([
    prisma.doctorDay.deleteMany(),
    prisma.scheduleException.deleteMany(),
    prisma.doctorSchedule.deleteMany(),
    prisma.clinicService.deleteMany(),
  ]);
  await prisma.doctor.deleteMany();
  await prisma.user.deleteMany();
  await prisma.clinic.deleteMany();

  if (redis.status === 'ready') {
    await redis.flushdb();
  }
}

export async function createClinicFixture(slugSuffix = crypto.randomUUID().slice(0, 8)) {
  const passwordHash = await bcrypt.hash('Password@123', 10);

  const clinic = await prisma.clinic.create({
    data: {
      name: `Test Clinic ${slugSuffix}`,
      address: 'Banjara Hills, Hyderabad',
      phone: `+914011${String(Math.floor(100000 + Math.random() * 899999))}`,
      timezone: 'Asia/Kolkata',
      slug: `test-clinic-${slugSuffix}`,
    },
  });

  const suffix = slugSuffix.toLowerCase();

  const admin = await prisma.user.create({
    data: {
      role: 'admin',
      name: 'Admin User',
      phone: `+9191${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      email: `admin-${suffix}@clinicq.test`,
      passwordHash,
      clinicId: clinic.id,
      consentAcceptedAt: new Date(),
    },
  });

  const receptionist = await prisma.user.create({
    data: {
      role: 'receptionist',
      name: 'Reception User',
      phone: `+9192${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      email: `reception-${suffix}@clinicq.test`,
      passwordHash,
      clinicId: clinic.id,
      consentAcceptedAt: new Date(),
    },
  });

  const doctorUser = await prisma.user.create({
    data: {
      role: 'doctor',
      name: 'Dr. Test Doctor',
      phone: `+9193${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      email: `doctor-${suffix}@clinicq.test`,
      passwordHash,
      clinicId: clinic.id,
      consentAcceptedAt: new Date(),
    },
  });

  const doctor = await prisma.doctor.create({
    data: {
      clinicId: clinic.id,
      userId: doctorUser.id,
      specialization: 'General Physician',
      slotMinutes: 15,
      avgConsultMinutes: 10,
      isActive: true,
    },
  });

  // Schedule all 7 days with a lunch break 13:00-14:00 so tests work on any weekday
  const scheduleRows = [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [
    { doctorId: doctor.id, weekday, startTime: '09:00', endTime: '13:00' },
    { doctorId: doctor.id, weekday, startTime: '14:00', endTime: '18:00' },
  ]);
  await prisma.doctorSchedule.createMany({ data: scheduleRows });

  return {
    clinic,
    admin,
    receptionist,
    doctorUser,
    doctor,
    password: 'Password@123',
  };
}

export async function createPatientUser(index = 1) {
  const num = String(80000000 + index).padStart(8, '0');
  return prisma.user.create({
    data: {
      role: 'patient',
      name: `Patient ${index}`,
      phone: `+9199${num}`,
      consentAcceptedAt: new Date(),
    },
  });
}

export function futureClinicDateStr(daysAhead = 2): string {
  const target = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return formatVisitDateInTimezone(target, 'Asia/Kolkata');
}

export function todayClinicDateStr(): string {
  return formatVisitDateInTimezone(new Date(), 'Asia/Kolkata');
}

export { toDbDate };
