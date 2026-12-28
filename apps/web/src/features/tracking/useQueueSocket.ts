import * as React from 'react';
import type { AppointmentStatus } from '@clinicq/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { createClinicSocket } from '@/lib/socket';

export interface LiveTokenSnapshot {
  appointmentId: string;
  doctorId: string;
  doctorName: string;
  roomLabel?: string | null;
  clinicName: string;
  visitDate: string;
  slotStart: string;
  status: AppointmentStatus;
  yourToken: number;
  nowServingToken: number;
  patientsAhead: number;
  queueStatus: 'open' | 'paused' | 'closed';
  delayNote: string | null;
  eventSeq?: number;
  waitEstimate: {
    minMinutes: number;
    maxMinutes: number;
    avgConsultMinutes: number;
  };
}

export function useQueueSocket(appointmentId?: string) {
  const queryClient = useQueryClient();
  const [socketConnected, setSocketConnected] = React.useState(false);
  const lastSeqRef = React.useRef<number>(0);

  const queryKey = React.useMemo(
    () => ['queue-mine', appointmentId ?? 'default'] as const,
    [appointmentId],
  );

  const query = useQuery({
    queryKey,
    queryFn: () => {
      const qs = appointmentId ? `?appointmentId=${encodeURIComponent(appointmentId)}` : '';
      return apiFetch<LiveTokenSnapshot>(`/queue/mine${qs}`);
    },
    // Fall back to 15-second REST polling whenever Socket.io is disconnected
    refetchInterval: socketConnected ? false : 15_000,
    retry: 1,
  });

  const activeAppointmentId = query.data?.appointmentId ?? appointmentId;

  React.useEffect(() => {
    if (!activeAppointmentId) return;
    lastSeqRef.current = 0;

    const socket = createClinicSocket();

    const handleConnect = () => {
      setSocketConnected(true);
      socket.emit('join:appointment', { appointmentId: activeAppointmentId });
      socket.emit('sync:snapshot', { kind: 'appointment', appointmentId: activeAppointmentId });
      // Refetch full REST snapshot on every connect/reconnect to prevent missed events
      void queryClient.invalidateQueries({ queryKey });
    };

    const handleDisconnect = () => {
      setSocketConnected(false);
    };

    const handleTokenUpdate = (payload: LiveTokenSnapshot) => {
      if (payload.appointmentId !== activeAppointmentId) return;
      if (typeof payload.eventSeq === 'number') {
        if (payload.eventSeq < lastSeqRef.current) return;
        lastSeqRef.current = payload.eventSeq;
      }
      queryClient.setQueryData(queryKey, payload);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('token:updated', handleTokenUpdate);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('token:updated', handleTokenUpdate);
      socket.disconnect();
    };
  }, [activeAppointmentId, queryClient, queryKey]);

  return {
    ...query,
    socketConnected,
  };
}
