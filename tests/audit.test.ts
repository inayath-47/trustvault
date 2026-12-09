import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuditAction, Prisma, Role } from "@/generated/prisma/client";
import { createAuditLog, verifyAuditChain } from "@/lib/audit";
import { hashSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import { GET as auditGet } from "@/app/api/audit/route";

interface MockAuditRow {
  id: number;
  actorId: string;
  action: AuditAction;
  documentId: string | null;
  metadata: Prisma.JsonValue;
  prevHash: string | null;
  rowHash: string;
  createdAt: Date;
}

interface MockUserRow {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
}

interface MockDocumentRow {
  id: string;
  ownerId: string;
  title: string;
}

interface MockSessionRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

const state = vi.hoisted(() => ({
  nextAuditId: 1,
  auditLogs: [] as MockAuditRow[],
  users: [] as MockUserRow[],
  documents: [] as MockDocumentRow[],
  sessions: [] as MockSessionRow[],
}));

const { mockExecuteRaw } = vi.hoisted(() => ({
  mockExecuteRaw: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/lib/prisma", () => {
  const txClient = {
    $executeRaw: mockExecuteRaw,
    auditLog: {
      findFirst: vi.fn(async (args?: { orderBy?: { id: "asc" | "desc" } }) => {
        if (state.auditLogs.length === 0) return null;
        const sorted = [...state.auditLogs].sort((a, b) =>
          args?.orderBy?.id === "desc" ? b.id - a.id : a.id - b.id
        );
        return sorted[0];
      }),
      findMany: vi.fn(
        async (args?: {
          where?: Prisma.AuditLogWhereInput;
          orderBy?: { id: "asc" | "desc" };
          select?: Record<string, unknown>;
        }) => {
          let rows = [...state.auditLogs];

          if (args?.where?.OR && Array.isArray(args.where.OR)) {
            const orClauses = args.where.OR;
            rows = rows.filter((row) =>
              orClauses.some((clause) => {
                if (
                  clause.actorId &&
                  clause.action &&
                  row.actorId === clause.actorId &&
                  row.action === clause.action
                ) {
                  return true;
                }
                if (
                  clause.documentId &&
                  typeof clause.documentId === "object" &&
                  "in" in clause.documentId &&
                  Array.isArray(clause.documentId.in)
                ) {
                  return (
                    row.documentId !== null &&
                    clause.documentId.in.includes(row.documentId)
                  );
                }
                return false;
              })
            );
          }

          rows.sort((a, b) =>
            args?.orderBy?.id === "desc" ? b.id - a.id : a.id - b.id
          );

          return rows.map((row) => {
            const actor = state.users.find((u) => u.id === row.actorId);
            return {
              ...row,
              ...(args?.select && "actor" in args.select
                ? { actor: { email: actor?.email ?? "unknown@local" } }
                : {}),
            };
          });
        }
      ),
      create: vi.fn(
        async (args: {
          data: {
            actorId: string;
            action: AuditAction;
            documentId: string | null;
            metadata: Prisma.JsonValue;
            prevHash: string | null;
            rowHash: string;
            createdAt: Date;
          };
        }) => {
          const row: MockAuditRow = {
            id: state.nextAuditId++,
            actorId: args.data.actorId,
            action: args.data.action,
            documentId: args.data.documentId,
            // Simulate PostgreSQL JSONB round-trip
            metadata: JSON.parse(JSON.stringify(args.data.metadata)),
            prevHash: args.data.prevHash,
            rowHash: args.data.rowHash,
            createdAt: new Date(args.data.createdAt.getTime()),
          };
          state.auditLogs.push(row);
          return row;
        }
      ),
    },
    document: {
      findMany: vi.fn(
        async (args?: {
          where?: { ownerId?: string; id?: { in: string[] } };
        }) => {
          let docs = [...state.documents];
          if (args?.where?.ownerId) {
            docs = docs.filter((d) => d.ownerId === args.where?.ownerId);
          }
          if (args?.where?.id?.in) {
            const allowedIds = args.where.id.in;
            docs = docs.filter((d) => allowedIds.includes(d.id));
          }
          return docs;
        }
      ),
    },
    session: {
      findUnique: vi.fn(async (args: { where: { tokenHash: string } }) => {
        const session = state.sessions.find(
          (s) => s.tokenHash === args.where.tokenHash
        );
        if (!session) return null;
        const user = state.users.find((u) => u.id === session.userId);
        if (!user) return null;
        return { ...session, user };
      }),
      deleteMany: vi.fn(async (args: { where: { id?: string } }) => {
        if (args.where.id) {
          state.sessions = state.sessions.filter((s) => s.id !== args.where.id);
        }
        return { count: 1 };
      }),
    },
  };

  return {
    prisma: {
      ...txClient,
      $transaction: vi.fn(
        async <T>(callback: (tx: typeof txClient) => Promise<T>) =>
          callback(txClient)
      ),
    },
  };
});

async function seedSampleAuditChain() {
  await createAuditLog({
    actorId: "user-alice",
    action: AuditAction.LOGIN,
    documentId: null,
    metadata: { ip: "127.0.0.1", userAgent: "vitest" },
  });
  await createAuditLog({
    actorId: "user-alice",
    action: AuditAction.UPLOAD,
    documentId: "doc-alice-1",
    metadata: { title: "Alice Secret", sizeBytes: 2048 },
  });
  await createAuditLog({
    actorId: "user-alice",
    action: AuditAction.SHARE,
    documentId: "doc-alice-1",
    metadata: { sharedWithUserId: "user-bob", permission: "VIEW" },
  });
  await createAuditLog({
    actorId: "user-bob",
    action: AuditAction.VIEW,
    documentId: "doc-alice-1",
    metadata: { via: "share" },
  });
  await createAuditLog({
    actorId: "user-bob",
    action: AuditAction.LOGIN,
    documentId: null,
    metadata: { ip: "10.0.0.2" },
  });
  await createAuditLog({
    actorId: "user-bob",
    action: AuditAction.UPLOAD,
    documentId: "doc-bob-1",
    metadata: { title: "Bob Plan" },
  });
  await createAuditLog({
    actorId: "user-alice",
    action: AuditAction.DELETE,
    documentId: "doc-deleted",
    metadata: { reason: "cleanup" },
  });
}

describe("AuditLog hash chain & verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.nextAuditId = 1;
    state.auditLogs = [];
    state.users = [
      {
        id: "user-admin",
        email: "admin@trustvault.local",
        role: Role.ADMIN,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "user-alice",
        email: "alice@trustvault.local",
        role: Role.USER,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "user-bob",
        email: "bob@trustvault.local",
        role: Role.USER,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ];
    state.documents = [
      { id: "doc-alice-1", ownerId: "user-alice", title: "Alice Secret" },
      { id: "doc-bob-1", ownerId: "user-bob", title: "Bob Plan" },
    ];
    state.sessions = [
      {
        id: "sess-admin",
        userId: "user-admin",
        tokenHash: hashSessionToken("admin-raw-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
      {
        id: "sess-alice",
        userId: "user-alice",
        tokenHash: hashSessionToken("alice-raw-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
    ];
  });

  it("returns valid: true with totalRecords: 0 and headHash: null when empty", async () => {
    const result = await verifyAuditChain();

    expect(result).toEqual({
      valid: true,
      totalRecords: 0,
      headHash: null,
    });
  });

  it("maintains strict prevHash -> rowHash linkage and verifies across multiple events", async () => {
    await seedSampleAuditChain();

    expect(state.auditLogs).toHaveLength(7);
    expect(state.auditLogs[0].prevHash).toBeNull();
    for (let i = 1; i < state.auditLogs.length; i++) {
      expect(state.auditLogs[i].prevHash).toBe(state.auditLogs[i - 1].rowHash);
    }
    expect(mockExecuteRaw).toHaveBeenCalledTimes(7);

    const verification = await verifyAuditChain();
    expect(verification).toEqual({
      valid: true,
      totalRecords: 7,
      headHash: state.auditLogs[6].rowHash,
    });
  });

  it("detects tampering when `action` is modified", async () => {
    await seedSampleAuditChain();

    state.auditLogs[2].action = AuditAction.DOWNLOAD;

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(3);
    expect(verification.totalRecords).toBe(7);
  });

  it("detects tampering when `actorId` is modified", async () => {
    await seedSampleAuditChain();

    state.auditLogs[1].actorId = "user-bob";

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(2);
    expect(verification.totalRecords).toBe(7);
  });

  it("detects tampering when `documentId` is modified", async () => {
    await seedSampleAuditChain();

    state.auditLogs[3].documentId = "doc-bob-1";

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(4);
  });

  it("detects tampering when `metadata` is modified", async () => {
    await seedSampleAuditChain();

    state.auditLogs[0].metadata = { ip: "99.99.99.99", userAgent: "vitest" };

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(1);
  });

  it("detects tampering when `prevHash` is modified", async () => {
    await seedSampleAuditChain();

    state.auditLogs[4].prevHash = "f".repeat(64);

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(5);
  });

  it("detects tampering if genesis row `prevHash` is non-null", async () => {
    await seedSampleAuditChain();

    state.auditLogs[0].prevHash = "0".repeat(64);

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(1);
  });

  it("detects a deleted middle row via prevHash linkage break", async () => {
    await seedSampleAuditChain();

    state.auditLogs.splice(1, 1); // Remove id: 2

    const verification = await verifyAuditChain();
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtId).toBe(3);
  });
});

describe("GET /api/audit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.nextAuditId = 1;
    state.auditLogs = [];
    state.users = [
      {
        id: "user-admin",
        email: "admin@trustvault.local",
        role: Role.ADMIN,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "user-alice",
        email: "alice@trustvault.local",
        role: Role.USER,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "user-bob",
        email: "bob@trustvault.local",
        role: Role.USER,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ];
    state.documents = [
      { id: "doc-alice-1", ownerId: "user-alice", title: "Alice Secret" },
      { id: "doc-bob-1", ownerId: "user-bob", title: "Bob Plan" },
    ];
    state.sessions = [
      {
        id: "sess-admin",
        userId: "user-admin",
        tokenHash: hashSessionToken("admin-raw-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
      {
        id: "sess-alice",
        userId: "user-alice",
        tokenHash: hashSessionToken("alice-raw-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
    ];
  });

  it("returns 401 with Cache-Control: no-store when unauthenticated", async () => {
    const req = new NextRequest("http://localhost/api/audit");
    const res = await auditGet(req);

    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns all logs with actorEmail, documentTitle, and global verification for ADMIN", async () => {
    await seedSampleAuditChain();

    const req = new NextRequest("http://localhost/api/audit", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=admin-raw-token` },
    });
    const res = await auditGet(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body.verification).toEqual({
      valid: true,
      totalRecords: 7,
      headHash: state.auditLogs[6].rowHash,
    });
    expect(body.logs).toHaveLength(7);

    const aliceUpload = body.logs.find(
      (l: { id: number }) => l.id === 2
    );
    expect(aliceUpload.actorEmail).toBe("alice@trustvault.local");
    expect(aliceUpload.documentTitle).toBe("Alice Secret");

    const deletedDocLog = body.logs.find(
      (l: { id: number }) => l.id === 7
    );
    expect(deletedDocLog.documentId).toBe("doc-deleted");
    expect(deletedDocLog.documentTitle).toBeNull();
  });

  it("returns only owned-document logs and own LOGINs for USER, plus global verification", async () => {
    await seedSampleAuditChain();

    const req = new NextRequest("http://localhost/api/audit", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=alice-raw-token` },
    });
    const res = await auditGet(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Global verification still covers all 7 records in the chain
    expect(body.verification).toEqual({
      valid: true,
      totalRecords: 7,
      headHash: state.auditLogs[6].rowHash,
    });

    // Alice should see: id 1 (Alice LOGIN), id 2 (Alice UPLOAD on doc-alice-1),
    // id 3 (Alice SHARE on doc-alice-1), id 4 (Bob VIEW on doc-alice-1).
    // Alice should NOT see: id 5 (Bob LOGIN), id 6 (Bob UPLOAD on doc-bob-1), id 7 (deleted doc).
    const returnedIds = body.logs.map((l: { id: number }) => l.id);
    expect(returnedIds).toEqual([4, 3, 2, 1]);
  });
});
