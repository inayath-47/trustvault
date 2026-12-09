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
