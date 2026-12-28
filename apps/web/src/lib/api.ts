import type { Role, StaffPermission } from '@clinicq/shared';

const configuredApiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
export const API_BASE_URL = configuredApiUrl
  ? configuredApiUrl.replace(/\/$/, '')
  : import.meta.env.PROD && typeof window !== 'undefined'
    ? window.location.origin
    : 'http://localhost:4000';

export interface AuthUserDto {
  id: string;
  role: Role;
  name: string;
  phone: string;
  email: string | null;
  clinicId: string | null;
  permissions?: Partial<Record<StaffPermission, boolean>>;
  doctorProfile?: { id: string; specialization: string; slotMinutes: number } | null;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Access token kept strictly in JS memory, never localStorage
let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;
let authInvalidatedHandler: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function onAuthInvalidated(handler: () => void): void {
  authInvalidatedHandler = handler;
}

export async function refreshSession(): Promise<{ accessToken: string; user: AuthUserDto } | null> {
  const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    setAccessToken(null);
    return null;
  }
  const data = (await res.json()) as { accessToken: string; user: AuthUserDto };
  setAccessToken(data.accessToken);
  return data;
}

async function singleFlightRefresh(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = refreshSession()
      .then((res) => res?.accessToken ?? null)
      .catch(() => null)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

interface FetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipAuthRefresh?: boolean;
}

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { body, headers: customHeaders, skipAuthRefresh, ...rest } = options;

  const makeRequest = async (token: string | null): Promise<Response> => {
    const headers = new Headers(customHeaders);
    if (body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    return fetch(`${API_BASE_URL}${path}`, {
      ...rest,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  let res = await makeRequest(accessToken);

  if (res.status === 401 && !skipAuthRefresh) {
    const refreshed = await singleFlightRefresh();
    if (refreshed) {
      res = await makeRequest(refreshed);
    } else if (authInvalidatedHandler) {
      authInvalidatedHandler();
    }
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!res.ok) {
    const errObj = (parsed.error ?? {}) as { code?: string; message?: string; details?: unknown };
    throw new ApiError(
      res.status,
      errObj.code ?? 'HTTP_ERROR',
      errObj.message ?? `Request failed (${res.status})`,
      errObj.details,
    );
  }

  return parsed as T;
}
