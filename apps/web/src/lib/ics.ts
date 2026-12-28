function toIcsUtc(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

export function downloadAppointmentIcs(params: {
  id: string;
  clinicName: string;
  doctorName: string;
  tokenNo: number;
  slotStart: string;
  slotEnd: string;
}): void {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClinicQ//Appointments//EN',
    'BEGIN:VEVENT',
    `UID:${params.id}@clinicq.in`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString())}`,
    `DTSTART:${toIcsUtc(params.slotStart)}`,
    `DTEND:${toIcsUtc(params.slotEnd)}`,
    `SUMMARY:ClinicQ Token #${params.tokenNo} - ${params.doctorName}`,
    `DESCRIPTION:Appointment at ${params.clinicName}. Token #${params.tokenNo}.`,
    `LOCATION:${params.clinicName}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([lines], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `clinicq-token-${params.tokenNo}.ics`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
