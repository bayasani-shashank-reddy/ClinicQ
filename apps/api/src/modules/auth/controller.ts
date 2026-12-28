import type { CookieOptions, Request, Response } from 'express';
import type {
  OtpRequestInput,
  OtpVerifyInput,
  StaffLoginInput,
  UpdatePatientPreferencesInput,
} from '@clinicq/shared';
import { env } from '../../config/env.js';
import { clientIp } from '../../middleware/rateLimit.js';
import { AppError } from '../../utils/AppError.js';
import * as authService from './service.js';

const REFRESH_COOKIE_NAME = 'clinicq_refresh';

function assertSameAllowedOrigin(req: Request): void {
  const origin = req.header('origin');
  if (!origin) return;
  const allowed = env.CORS_ORIGIN.split(',').map((s) => s.trim());
  if (!allowed.includes(origin)) {
    throw new AppError(403, 'CSRF_ORIGIN_DENIED', 'Cross-origin credentialed request denied');
  }
}

function refreshCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production' || env.COOKIE_CROSS_SITE,
    sameSite: env.COOKIE_CROSS_SITE ? 'none' : 'lax',
    path: '/auth',
    maxAge: env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
  };
}

function sessionMeta(req: Request): authService.SessionMeta {
  return {
    userAgent: req.header('user-agent'),
    ipAddress: clientIp(req),
  };
}

export async function requestOtpHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as OtpRequestInput;
  const result = await authService.requestPatientOtp(body.phone);
  res.status(200).json(result);
}

export async function verifyOtpHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as OtpVerifyInput;
  const bundle = await authService.verifyPatientOtp(body, sessionMeta(req));
  res.cookie(REFRESH_COOKIE_NAME, bundle.refreshToken, refreshCookieOptions());
  res.status(200).json({
    accessToken: bundle.accessToken,
    user: bundle.user,
  });
}

export async function staffLoginHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as StaffLoginInput;
  const bundle = await authService.loginStaff(body, sessionMeta(req));
  res.cookie(REFRESH_COOKIE_NAME, bundle.refreshToken, refreshCookieOptions());
  res.status(200).json({
    accessToken: bundle.accessToken,
    user: bundle.user,
  });
}

export async function refreshHandler(req: Request, res: Response): Promise<void> {
  assertSameAllowedOrigin(req);
  const token = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE_NAME];
  const bundle = await authService.refreshAuthSession(token, sessionMeta(req));
  res.cookie(REFRESH_COOKIE_NAME, bundle.refreshToken, refreshCookieOptions());
  res.status(200).json({
    accessToken: bundle.accessToken,
    user: bundle.user,
  });
}

export async function logoutHandler(req: Request, res: Response): Promise<void> {
  assertSameAllowedOrigin(req);
  const token = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE_NAME];
  await authService.logoutSession(token);
  res.clearCookie(REFRESH_COOKIE_NAME, { ...refreshCookieOptions(), maxAge: 0 });
  res.status(204).send();
}

export async function meHandler(req: Request, res: Response): Promise<void> {
  const user = await authService.getCurrentUser(req.user!.sub);
  res.status(200).json({ user });
}

export async function updateMeHandler(req: Request, res: Response): Promise<void> {
  const user = await authService.updateMyProfileAndPreferences(
    req.user!.sub,
    req.body as UpdatePatientPreferencesInput,
  );
  res.status(200).json({ user });
}

export async function exportMeHandler(req: Request, res: Response): Promise<void> {
  const data = await authService.exportMyPatientData(req.user!.sub);
  res.status(200).json(data);
}

export async function deleteMeHandler(req: Request, res: Response): Promise<void> {
  const result = await authService.deleteMyPatientData(req.user!.sub);
  res.clearCookie(REFRESH_COOKIE_NAME, { ...refreshCookieOptions(), maxAge: 0 });
  res.status(200).json(result);
}

export async function listSessionsHandler(req: Request, res: Response): Promise<void> {
  const sessions = await authService.listUserSessions(req.user!.sub);
  res.status(200).json({ sessions });
}

export async function revokeSessionHandler(req: Request, res: Response): Promise<void> {
  const result = await authService.revokeUserSession(req.user!.sub, String(req.params.id));
  res.status(200).json(result);
}
