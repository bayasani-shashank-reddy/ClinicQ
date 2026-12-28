import { prisma } from '../../config/db.js';
import { AppError } from '../../utils/AppError.js';
import { computeWaitCalibrationMetrics } from '../../utils/waitTime.js';

export async function getClinicAnalytics(clinicId: string, days = 30) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, name: true, timezone: true },
  });
  if (!clinic) {
    throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
  }

  const safeDays = Math.min(90, Math.max(1, days));
  const since = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

  const [appointments, doctors, feedback] = await Promise.all([
    prisma.appointment.findMany({
      where: { clinicId, createdAt: { gte: since } },
      select: {
        id: true,
        doctorId: true,
        status: true,
        source: true,
        slotStart: true,
        consultStartedAt: true,
        consultEndedAt: true,
        predictedWaitMin: true,
        predictedWaitMax: true,
        actualWaitMinutes: true,
      },
    }),
    prisma.doctor.findMany({
      where: { clinicId },
      select: {
        id: true,
        specialization: true,
        slotMinutes: true,
        avgConsultMinutes: true,
        user: { select: { name: true } },
      },
    }),
    prisma.patientFeedback.findMany({
      where: { clinicId, createdAt: { gte: since } },
      select: { rating: true },
    }),
  ]);

  const totalBookings = appointments.length;
  const completed = appointments.filter((a) => a.status === 'completed');
  const noShows = appointments.filter((a) => a.status === 'no_show');
  const cancelled = appointments.filter((a) => a.status === 'cancelled');
  const checkedInOrBeyond = appointments.filter(
    (a) => a.status === 'checked_in' || a.status === 'in_consultation' || a.status === 'completed',
  );
  const walkIns = appointments.filter((a) => a.source === 'walk_in');

  // Peak-hour heatmap in clinic timezone
  const hourCounts = new Map<number, number>();
  for (let h = 8; h <= 22; h += 1) hourCounts.set(h, 0);
  const hourFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: clinic.timezone,
    hour: '2-digit',
    hour12: false,
  });

  for (const a of appointments) {
    if (a.status === 'cancelled') continue;
    const h = Number(hourFormatter.format(a.slotStart)) % 24;
    hourCounts.set(h, (hourCounts.get(h) ?? 0) + 1);
  }

  const peakHours = Array.from(hourCounts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hour, count]) => ({ hour, count }));

  // Wait-time accuracy calibration (MAE & interval coverage)
  const calibrationSamples = appointments
    .filter(
      (a) =>
        a.predictedWaitMin !== null && a.predictedWaitMax !== null && a.actualWaitMinutes !== null,
    )
    .map((a) => ({
      predictedMin: a.predictedWaitMin!,
      predictedMax: a.predictedWaitMax!,
      actualMinutes: a.actualWaitMinutes!,
    }));

  const waitAccuracy = computeWaitCalibrationMetrics(calibrationSamples);

  const actualWaits = appointments
    .map((a) => a.actualWaitMinutes)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const avgActualWaitMinutes =
    actualWaits.length > 0
      ? Math.round((actualWaits.reduce((s, v) => s + v, 0) / actualWaits.length) * 10) / 10
      : 0;

  // Per-doctor utilization
  const doctorUtilization = doctors.map((doc) => {
    const docAppts = appointments.filter((a) => a.doctorId === doc.id);
    const docCompleted = docAppts.filter((a) => a.status === 'completed');
    const docNoShows = docAppts.filter((a) => a.status === 'no_show');
    const consultMinutes = docCompleted.reduce((sum, a) => {
      if (!a.consultStartedAt || !a.consultEndedAt) return sum;
      const diff = (a.consultEndedAt.getTime() - a.consultStartedAt.getTime()) / 60_000;
      return sum + (diff > 0 && diff <= 120 ? diff : doc.avgConsultMinutes);
    }, 0);

    return {
      doctorId: doc.id,
      doctorName: doc.user.name,
      specialization: doc.specialization,
      totalAppointments: docAppts.length,
      completedCount: docCompleted.length,
      noShowCount: docNoShows.length,
      avgConsultMinutes: doc.avgConsultMinutes,
      totalConsultMinutes: Math.round(consultMinutes),
    };
  });

  const avgFeedbackRating =
    feedback.length > 0
      ? Math.round((feedback.reduce((s, f) => s + f.rating, 0) / feedback.length) * 10) / 10
      : null;

  return {
    clinicId: clinic.id,
    clinicName: clinic.name,
    windowDays: safeDays,
    summary: {
      totalBookings,
      completedCount: completed.length,
      checkedInCount: checkedInOrBeyond.length,
      noShowCount: noShows.length,
      cancelledCount: cancelled.length,
      walkInCount: walkIns.length,
      noShowRatePercent:
        totalBookings > 0 ? Math.round((noShows.length / totalBookings) * 1000) / 10 : 0,
      avgActualWaitMinutes,
      avgFeedbackRating,
      feedbackCount: feedback.length,
    },
    funnel: {
      booked: totalBookings,
      checkedIn: checkedInOrBeyond.length,
      completed: completed.length,
      cancelled: cancelled.length,
      noShow: noShows.length,
    },
    waitAccuracy,
    peakHours,
    doctorUtilization,
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  // Neutralize spreadsheet formula injection (=, +, -, @)
  const neutralized = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (neutralized.includes(',') || neutralized.includes('"') || neutralized.includes('\n')) {
    return `"${neutralized.replaceAll('"', '""')}"`;
  }
  return neutralized;
}

export function formatAnalyticsAsCsv(
  report: Awaited<ReturnType<typeof getClinicAnalytics>>,
): string {
  const lines: string[] = [
    'Section,Metric,Value',
    ['Summary', 'Clinic', escapeCsvCell(report.clinicName)].join(','),
    ['Summary', 'Window Days', report.windowDays].join(','),
    ['Summary', 'Total Bookings', report.summary.totalBookings].join(','),
    ['Summary', 'Completed Visits', report.summary.completedCount].join(','),
    ['Summary', 'No-Show Rate (%)', report.summary.noShowRatePercent].join(','),
    ['Summary', 'Avg Actual Wait (min)', report.summary.avgActualWaitMinutes].join(','),
    ['WaitAccuracy', 'Samples', report.waitAccuracy.sampleCount].join(','),
    ['WaitAccuracy', 'MAE (min)', report.waitAccuracy.maeMinutes].join(','),
    ['WaitAccuracy', 'Interval Coverage (%)', report.waitAccuracy.intervalCoveragePercent].join(
      ',',
    ),
    '',
    'Doctor,Specialization,Appointments,Completed,No-Shows,Total Consult Minutes',
    ...report.doctorUtilization.map((d) =>
      [
        escapeCsvCell(d.doctorName),
        escapeCsvCell(d.specialization),
        d.totalAppointments,
        d.completedCount,
        d.noShowCount,
        d.totalConsultMinutes,
      ].join(','),
    ),
  ];
  return lines.join('\n');
}
