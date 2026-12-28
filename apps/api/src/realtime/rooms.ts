export function doctorDayRoom(doctorId: string, visitDateStr: string): string {
  return `doctor:${doctorId}:${visitDateStr}`;
}

export function appointmentRoom(appointmentId: string): string {
  return `appointment:${appointmentId}`;
}

export function boardRoom(clinicSlug: string): string {
  return `board:${clinicSlug}`;
}
