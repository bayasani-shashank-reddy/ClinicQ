import { io, type Socket } from 'socket.io-client';
import { API_BASE_URL, getAccessToken } from './api.js';

export function createClinicSocket(options: { boardSlug?: string } = {}): Socket {
  const token = getAccessToken();
  return io(API_BASE_URL, {
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
    auth: options.boardSlug ? { boardSlug: options.boardSlug } : { token },
  });
}
