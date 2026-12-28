import crypto from 'node:crypto';
import { env } from '../../config/env.js';

function getQrSigningSecret(): string {
  return env.QR_SIGNING_SECRET ?? env.JWT_ACCESS_SECRET;
}

/**
 * Extracts a signed QR pass token (`v2....`) or appointment reference (`CQ-...`)
 * from either a full pass URL (`https://<app>/pass#<token>`), a relative URL (`/pass#<token>`),
 * or a legacy bare token/ref string.
 */
export function extractQrToken(raw: string): string {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx >= 0 && hashIdx + 1 < trimmed.length) {
    const fragment = decodeURIComponent(trimmed.slice(hashIdx + 1)).trim();
    if (fragment) return fragment;
  }
  return trimmed;
}

/**
 * Builds the canonical HTTPS URL encoded inside appointment QR codes so standard
 * phone cameras open the public receipt page directly.
 */
export function buildQrPassUrl(qrToken: string): string {
  const base = (env.PUBLIC_APP_URL ?? env.CORS_ORIGIN.split(',')[0] ?? 'http://localhost:5173')
    .trim()
    .replace(/\/+$/, '');
  return `${base}/pass#${encodeURIComponent(qrToken)}`;
}

export function maskPatientName(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'Patient';
  return parts
    .map((part) => (part.length <= 1 ? `${part}*` : `${part[0]}${'*'.repeat(Math.min(3, part.length - 1))}`))
    .join(' ');
}

export function maskPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 4) return '••••';
  const tail = clean.slice(-4);
  if (clean.startsWith('+91') && clean.length >= 10) {
    return `+91 ••••••${tail}`;
  }
  return `${'•'.repeat(Math.max(4, clean.length - 4))}${tail}`;
}

export function generateAppointmentRefCode(appointmentId: string): string {
  const clean = appointmentId.replaceAll('-', '').slice(0, 6).toUpperCase();
  const suffix = crypto.randomBytes(1).toString('hex').toUpperCase();
  return `CQ-${clean}${suffix}`;
}

/**
 * Generates an expiring, cryptographically signed HMAC-SHA256 QR pass payload:
 * `v2.<appointmentId>.<refCode>.<expiresAtUnix>.<sigHex>`
 */
export function signQrPassToken(
  appointmentId: string,
  refCode: string,
  expiresAt: Date = new Date(Date.now() + 24 * 60 * 60_000),
): string {
  const expUnix = Math.floor(expiresAt.getTime() / 1000);
  const payload = `v2.${appointmentId}.${refCode}.${expUnix}`;
  const sig = crypto
    .createHmac('sha256', getQrSigningSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 32);
  return `${payload}.${sig}`;
}

export type VerifyQrResult =
  | { valid: true; appointmentId: string; refCode: string; expiresAt: Date }
  | { valid: false; reason: 'invalid' | 'expired' };

export function verifyQrPassToken(token: string, now: Date = new Date()): VerifyQrResult {
  const parts = token.trim().split('.');

  if (parts.length !== 5 || parts[0] !== 'v2') {
    return { valid: false, reason: 'invalid' };
  }

  const [, appointmentId, refCode, expStr, providedSig] = parts;
  if (!appointmentId || !refCode || !expStr || !providedSig) {
    return { valid: false, reason: 'invalid' };
  }

  const expUnix = Number(expStr);
  if (!Number.isFinite(expUnix) || expUnix <= 0) {
    return { valid: false, reason: 'invalid' };
  }

  const payload = `v2.${appointmentId}.${refCode}.${expUnix}`;
  const expectedSig = crypto
    .createHmac('sha256', getQrSigningSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 32);

  if (!/^[a-f0-9]{32}$/i.test(providedSig)) {
    return { valid: false, reason: 'invalid' };
  }

  const a = Buffer.from(providedSig.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'invalid' };
  }

  if (Math.floor(now.getTime() / 1000) > expUnix) {
    return { valid: false, reason: 'expired' };
  }

  return {
    valid: true,
    appointmentId,
    refCode,
    expiresAt: new Date(expUnix * 1000),
  };
}
