import crypto from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../config/db.js';

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface AuditInput {
  clinicId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const v = obj[key];
    if (v !== undefined) {
      sorted[key] = canonicalize(v);
    }
  }
  return sorted;
}

function canonicalJson(value: unknown): string {
  if (value === undefined || value === null) return '';
  return JSON.stringify(canonicalize(value));
}

function computeEntryHash(
  previousHash: string | null,
  row: {
    id: string;
    clinicId: string;
    actorUserId: string | null;
    action: string;
    entityType: string;
    entityId: string;
    metadataJson: string;
  },
): string {
  const payload = [
    previousHash ?? 'GENESIS',
    row.id,
    row.clinicId,
    row.actorUserId ?? 'SYSTEM',
    row.action,
    row.entityType,
    row.entityId,
    row.metadataJson,
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export async function recordAuditLog(db: DbClient, input: AuditInput): Promise<void> {
  if ('$executeRawUnsafe' in db || '$executeRaw' in db) {
    // Serialize per-clinic audit log insertions within a transaction to prevent hash chain forks
    await (db as typeof prisma)
      .$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`audit:${input.clinicId}`}))`.catch(
      () => undefined,
    );
  }

  const prev = await db.auditLog.findFirst({
    where: { clinicId: input.clinicId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { entryHash: true },
  });

  const id = crypto.randomUUID();
  const previousHash = prev?.entryHash ?? null;
  const sanitizedMeta = input.metadata
    ? (canonicalize(input.metadata) as Record<string, unknown>)
    : undefined;
  const metadataJson = canonicalJson(sanitizedMeta);
  const entryHash = computeEntryHash(previousHash, {
    id,
    clinicId: input.clinicId,
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    metadataJson,
  });

  await db.auditLog.create({
    data: {
      id,
      clinicId: input.clinicId,
      actorUserId: input.actorUserId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      metadata: (sanitizedMeta ?? undefined) as Prisma.InputJsonValue | undefined,
      previousHash,
      entryHash,
    },
  });
}

export async function verifyClinicAuditChain(clinicId: string): Promise<{
  valid: boolean;
  checkedCount: number;
  brokenLogId?: string;
}> {
  const logs = await prisma.auditLog.findMany({
    where: { clinicId, entryHash: { not: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      clinicId: true,
      actorUserId: true,
      action: true,
      entityType: true,
      entityId: true,
      metadata: true,
      previousHash: true,
      entryHash: true,
    },
  });

  let expectedPrevHash: string | null = null;
  for (const log of logs) {
    if (log.previousHash !== expectedPrevHash) {
      return { valid: false, checkedCount: logs.length, brokenLogId: log.id };
    }
    const recomputed = computeEntryHash(log.previousHash, {
      id: log.id,
      clinicId: log.clinicId,
      actorUserId: log.actorUserId,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      metadataJson: canonicalJson(log.metadata),
    });
    if (recomputed !== log.entryHash) {
      return { valid: false, checkedCount: logs.length, brokenLogId: log.id };
    }
    expectedPrevHash = log.entryHash;
  }

  return { valid: true, checkedCount: logs.length };
}
