import crypto from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '../config/db.js';
import { isPrismaUniqueViolation } from './AppError.js';
import { RetryableTransactionError, withSerializableRetry } from './dbRetry.js';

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

async function appendAuditLogTx(tx: Prisma.TransactionClient, input: AuditInput): Promise<void> {
  // Serialize per-clinic audit log writes by updating the clinic's AuditHead document inside
  // the MongoDB transaction. Concurrent writers trigger WriteConflict (P2034) and retry cleanly.
  const existingHead = await tx.auditHead.findUnique({
    where: { clinicId: input.clinicId },
  });

  const previousHash = existingHead?.headHash ?? null;
  const seq = (existingHead?.seq ?? 0) + 1;
  const id = crypto.randomUUID();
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

  try {
    if (existingHead) {
      await tx.auditHead.update({
        where: { clinicId: input.clinicId },
        data: { seq, headHash: entryHash },
      });
    } else {
      await tx.auditHead.create({
        data: { clinicId: input.clinicId, seq, headHash: entryHash },
      });
    }
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new RetryableTransactionError('Concurrent audit head initialization conflict', err);
    }
    throw err;
  }

  await tx.auditLog.create({
    data: {
      id,
      clinicId: input.clinicId,
      seq,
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

export async function recordAuditLog(db: DbClient, input: AuditInput): Promise<void> {
  if ('$transaction' in db && typeof db.$transaction === 'function') {
    await withSerializableRetry(() =>
      db.$transaction((tx) => appendAuditLogTx(tx, input)),
    );
    return;
  }
  await appendAuditLogTx(db, input);
}

export async function verifyClinicAuditChain(clinicId: string): Promise<{
  valid: boolean;
  checkedCount: number;
  brokenLogId?: string;
}> {
  const logs = await prisma.auditLog.findMany({
    where: { clinicId, entryHash: { not: null } },
    orderBy: [{ seq: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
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
