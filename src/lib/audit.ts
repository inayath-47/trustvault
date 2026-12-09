import crypto from "node:crypto";
import { AuditAction, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

const AUDIT_LOG_ADVISORY_LOCK_ID = 74829104;

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalizeValue(v);
    }
    return sorted;
  }
  return value;
}

export interface ComputeAuditRowHashInput {
  prevHash: string | null;
  actorId: string;
  action: AuditAction;
  documentId: string | null;
  metadata: Prisma.InputJsonValue;
  createdAt: Date;
}

/**
 * Computes a deterministic SHA-256 hash over an audit log entry and the previous entry's hash.
 */
export function computeAuditRowHash(input: ComputeAuditRowHashInput): string {
  const canonicalPayload = JSON.stringify({
    prevHash: input.prevHash,
    actorId: input.actorId,
    action: input.action,
    documentId: input.documentId,
    metadata: canonicalizeValue(input.metadata),
    createdAt: input.createdAt.toISOString(),
  });

  return crypto.createHash("sha256").update(canonicalPayload).digest("hex");
}

export interface CreateAuditLogParams {
  actorId: string;
  action: AuditAction;
  documentId?: string | null;
  metadata?: Prisma.InputJsonObject;
  tx?: Prisma.TransactionClient;
}

async function appendAuditLog(
  client: Prisma.TransactionClient,
  params: Omit<CreateAuditLogParams, "tx">
) {
  // Serialize appends in Postgres so prevHash -> rowHash forms a strict linear chain.
  await client.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_LOG_ADVISORY_LOCK_ID})`;

  const lastEntry = await client.auditLog.findFirst({
    orderBy: { id: "desc" },
    select: { rowHash: true },
  });

  const createdAt = new Date();
  const prevHash = lastEntry?.rowHash ?? null;
  const documentId = params.documentId ?? null;
  const metadata: Prisma.InputJsonObject = params.metadata ?? {};

  const rowHash = computeAuditRowHash({
    prevHash,
    actorId: params.actorId,
    action: params.action,
    documentId,
    metadata,
    createdAt,
  });

  return client.auditLog.create({
    data: {
      actorId: params.actorId,
      action: params.action,
      documentId,
      metadata,
      prevHash,
      rowHash,
      createdAt,
    },
  });
}

export interface AuditChainVerificationResult {
  valid: boolean;
  brokenAtId?: number;
  reason?: string;
  totalRecords: number;
  headHash: string | null;
}

/**
 * Verifies the entire AuditLog hash chain from the genesis row (id ASC).
 * Checks both prevHash linkage and deterministic SHA-256 rowHash integrity.
 */
export async function verifyAuditChain(): Promise<AuditChainVerificationResult> {
  const entries = await prisma.auditLog.findMany({
    orderBy: { id: "asc" },
    select: {
      id: true,
      actorId: true,
      action: true,
      documentId: true,
      metadata: true,
      prevHash: true,
      rowHash: true,
      createdAt: true,
    },
  });

  if (entries.length === 0) {
    return {
      valid: true,
      totalRecords: 0,
      headHash: null,
    };
  }

  const headHash = entries[entries.length - 1].rowHash;
  let expectedPrevHash: string | null = null;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (entry.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        brokenAtId: entry.id,
        reason:
          i === 0
            ? "Genesis audit log entry must have null prevHash"
            : "prevHash does not match previous audit log entry's rowHash",
        totalRecords: entries.length,
        headHash,
      };
    }

    const expectedRowHash = computeAuditRowHash({
      prevHash: entry.prevHash,
      actorId: entry.actorId,
      action: entry.action,
      documentId: entry.documentId,
      metadata: entry.metadata as Prisma.InputJsonValue,
      createdAt: entry.createdAt,
    });

    if (entry.rowHash !== expectedRowHash) {
      return {
        valid: false,
        brokenAtId: entry.id,
        reason: "rowHash mismatch detected",
        totalRecords: entries.length,
        headHash,
      };
    }

    expectedPrevHash = entry.rowHash;
  }

  return {
    valid: true,
    totalRecords: entries.length,
    headHash,
  };
}

/**
 * Appends a tamper-evident, hash-chained entry to AuditLog.
 */
export async function createAuditLog(params: CreateAuditLogParams) {
  const { tx, ...rest } = params;
  if (tx) {
    return appendAuditLog(tx, rest);
  }
  return prisma.$transaction((innerTx) => appendAuditLog(innerTx, rest));
}
