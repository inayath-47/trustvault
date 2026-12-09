import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuditAction,
  Prisma,
  Role,
  SharePermission,
} from "@/generated/prisma/client";
import { hashSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import {
  deleteObject,
  getObject,
  putObject,
  StorageObjectNotFoundError,
} from "@/lib/storage";
import { GET as listDocumentsGet } from "@/app/api/documents/route";
import { POST as uploadDocumentPost } from "@/app/api/documents/upload/route";
import { GET as contentGet } from "@/app/api/documents/[id]/content/route";
import { GET as sharesGet } from "@/app/api/documents/[id]/shares/route";
import { POST as sharePost } from "@/app/api/documents/[id]/share/route";
import { DELETE as revokeShareDelete } from "@/app/api/documents/[id]/share/[userId]/route";
import { DELETE as deleteDocumentDelete } from "@/app/api/documents/[id]/route";

interface MockUser {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
}

interface MockSession {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

interface MockDocument {
  id: string;
  ownerId: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: Date;
}

interface MockShare {
  id: string;
  documentId: string;
  sharedWithUserId: string;
  permission: SharePermission;
  grantedBy: string;
  createdAt: Date;
}

interface MockAudit {
  id: number;
  actorId: string;
  action: AuditAction;
  documentId: string | null;
  metadata: Prisma.JsonValue;
  prevHash: string | null;
  rowHash: string;
  createdAt: Date;
}

const state = vi.hoisted(() => ({
  nextAuditId: 1,
  nextDocId: 1,
  nextShareId: 1,
  failNextDocumentCreate: false,
  users: [] as MockUser[],
  sessions: [] as MockSession[],
  documents: [] as MockDocument[],
  shares: [] as MockShare[],
  auditLogs: [] as MockAudit[],
}));

vi.mock("@/lib/prisma", () => {
  const txClient = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: {
      findUnique: vi.fn(
        async (args: { where: { id?: string; email?: string } }) => {
          if (args.where.id) {
            return state.users.find((u) => u.id === args.where.id) ?? null;
          }
          if (args.where.email) {
            return (
              state.users.find((u) => u.email === args.where.email) ?? null
            );
          }
          return null;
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
    document: {
      findMany: vi.fn(async (args?: { where?: { ownerId?: string } }) => {
        const docs = args?.where?.ownerId
          ? state.documents.filter((d) => d.ownerId === args.where?.ownerId)
          : [...state.documents];
        return docs.map((d) => {
          const owner = state.users.find((u) => u.id === d.ownerId);
          const shareCount = state.shares.filter(
            (s) => s.documentId === d.id
          ).length;
          return {
            ...d,
            owner: { email: owner?.email ?? "unknown@local" },
            _count: { shares: shareCount },
          };
        });
      }),
      findUnique: vi.fn(
        async (args: {
          where: { id: string };
          select?: {
            shares?: { where: { sharedWithUserId: string } };
          };
        }) => {
          const doc = state.documents.find((d) => d.id === args.where.id);
          if (!doc) return null;
          const sharedWithUserId =
            args.select?.shares?.where.sharedWithUserId ?? "";
          const shares = state.shares
            .filter(
              (s) =>
                s.documentId === doc.id &&
                s.sharedWithUserId === sharedWithUserId
            )
            .map((s) => ({ permission: s.permission }));
          return { ...doc, shares };
        }
      ),
      create: vi.fn(
        async (args: {
          data: {
            ownerId: string;
            title: string;
            originalFilename: string;
            mimeType: string;
            sizeBytes: number;
            storageKey: string;
          };
          select?: Record<string, boolean>;
        }) => {
          if (state.failNextDocumentCreate) {
            state.failNextDocumentCreate = false;
            throw new Error("Simulated DB failure");
          }
          const created: MockDocument = {
            id: `doc-${state.nextDocId++}`,
            ...args.data,
            createdAt: new Date(),
          };
          state.documents.push(created);

          if (!args.select) {
            return created;
          }

          const selected: Record<string, unknown> = {};
          for (const [key, include] of Object.entries(args.select)) {
            if (include && key in created) {
              selected[key] = created[key as keyof MockDocument];
            }
          }
          return selected;
        }
      ),
      delete: vi.fn(async (args: { where: { id: string } }) => {
        const idx = state.documents.findIndex((d) => d.id === args.where.id);
        const [removed] = state.documents.splice(idx, 1);
        return removed;
      }),
    },
    documentShare: {
      findMany: vi.fn(
        async (args: {
          where: { sharedWithUserId?: string; documentId?: string };
        }) => {
          const matching = state.shares.filter((s) => {
            if (
              args.where.sharedWithUserId &&
              s.sharedWithUserId !== args.where.sharedWithUserId
            ) {
              return false;
            }
            if (
              args.where.documentId &&
              s.documentId !== args.where.documentId
            ) {
              return false;
            }
            return true;
          });

          return matching.map((s) => {
            const doc = state.documents.find((d) => d.id === s.documentId)!;
            const docOwner = state.users.find((u) => u.id === doc?.ownerId);
            const sharedWithUser = state.users.find(
              (u) => u.id === s.sharedWithUserId
            );
            return {
              ...s,
              sharedWithUser: {
                email: sharedWithUser?.email ?? "unknown@local",
              },
              document: doc
                ? {
                    ...doc,
                    owner: { email: docOwner?.email ?? "unknown@local" },
                  }
                : null,
            };
          });
        }
      ),
      findUnique: vi.fn(
        async (args: {
          where: {
            documentId_sharedWithUserId: {
              documentId: string;
              sharedWithUserId: string;
            };
          };
        }) => {
          const key = args.where.documentId_sharedWithUserId;
          const share = state.shares.find(
            (s) =>
              s.documentId === key.documentId &&
              s.sharedWithUserId === key.sharedWithUserId
          );
          if (!share) return null;
          const sharedWithUser = state.users.find(
            (u) => u.id === share.sharedWithUserId
          );
          return {
            ...share,
            sharedWithUser: {
              email: sharedWithUser?.email ?? "unknown@local",
            },
          };
        }
      ),
      upsert: vi.fn(
        async (args: {
          where: {
            documentId_sharedWithUserId: {
              documentId: string;
              sharedWithUserId: string;
            };
          };
          update: { permission: SharePermission; grantedBy: string };
          create: {
            documentId: string;
            sharedWithUserId: string;
            permission: SharePermission;
            grantedBy: string;
          };
        }) => {
          const key = args.where.documentId_sharedWithUserId;
          const existing = state.shares.find(
            (s) =>
              s.documentId === key.documentId &&
              s.sharedWithUserId === key.sharedWithUserId
          );
          if (existing) {
            existing.permission = args.update.permission;
            existing.grantedBy = args.update.grantedBy;
            return existing;
          }
          const created: MockShare = {
            id: `share-${state.nextShareId++}`,
            ...args.create,
            createdAt: new Date(),
          };
          state.shares.push(created);
          return created;
        }
      ),
      delete: vi.fn(async (args: { where: { id: string } }) => {
        const idx = state.shares.findIndex((s) => s.id === args.where.id);
        const [removed] = state.shares.splice(idx, 1);
        return removed;
      }),
      deleteMany: vi.fn(async (args: { where: { documentId: string } }) => {
        const before = state.shares.length;
        state.shares = state.shares.filter(
          (s) => s.documentId !== args.where.documentId
        );
        return { count: before - state.shares.length };
      }),
    },
    auditLog: {
      findFirst: vi.fn(async () => {
        if (state.auditLogs.length === 0) return null;
        return state.auditLogs[state.auditLogs.length - 1];
      }),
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
          const row: MockAudit = {
            id: state.nextAuditId++,
            ...args.data,
          };
          state.auditLogs.push(row);
          return row;
        }
      ),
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

const createdStorageKeys = new Set<string>();

describe("Private storage adapter (local .vault_storage fallback)", () => {
  afterAll(async () => {
    for (const key of createdStorageKeys) {
      await deleteObject(key);
    }
    const vaultRoot = path.resolve(process.cwd(), ".vault_storage");
    const remaining = await fs.readdir(vaultRoot).catch(() => []);
    if (remaining.length === 0) {
      await fs.rmdir(vaultRoot).catch(() => {});
    }
  });

  it("writes, reads, and deletes objects cleanly without exposing URLs", async () => {
    const key = "unit-test-storage-key.bin";
    createdStorageKeys.add(key);
    const payload = Buffer.from("confidential-bytes-123");

    await putObject(key, payload, "text/plain");
    const readBack = await getObject(key);
    expect(readBack.equals(payload)).toBe(true);

    await deleteObject(key);
    await expect(getObject(key)).rejects.toThrow(StorageObjectNotFoundError);
    // Idempotent second delete
    await expect(deleteObject(key)).resolves.toBeUndefined();
  });

  it("rejects path traversal keys", async () => {
    await expect(
      putObject("../escape.txt", Buffer.from("x"), "text/plain")
    ).rejects.toThrow("Invalid storageKey");
    await expect(getObject("../../etc/passwd")).rejects.toThrow(
      "Invalid storageKey"
    );
  });

  it("refuses local .vault_storage fallback in production or Vercel without S3 env vars", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    try {
      vi.stubEnv("NODE_ENV", "production");
      await expect(
        putObject("prod-check.txt", Buffer.from("x"), "text/plain")
      ).rejects.toThrow("S3-compatible storage configuration");
      await expect(getObject("prod-check.txt")).rejects.toThrow(
        "S3-compatible storage configuration"
      );
      await expect(deleteObject("prod-check.txt")).rejects.toThrow(
        "S3-compatible storage configuration"
      );

      vi.unstubAllEnvs();
      vi.stubEnv("VERCEL", "1");
      await expect(
        putObject("vercel-check.txt", Buffer.from("x"), "text/plain")
      ).rejects.toThrow("S3-compatible storage configuration");
    } finally {
      vi.unstubAllEnvs();
      if (prevNodeEnv !== undefined) {
        vi.stubEnv("NODE_ENV", prevNodeEnv);
      }
      if (prevVercel !== undefined) {
        vi.stubEnv("VERCEL", prevVercel);
      }
    }
  });
});

describe("Documents, streaming, sharing, revocation, and deletion APIs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.nextAuditId = 1;
    state.nextDocId = 1;
    state.nextShareId = 1;
    state.failNextDocumentCreate = false;
    state.documents = [];
    state.shares = [];
    state.auditLogs = [];
    state.users = [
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
      {
        id: "user-charlie",
        email: "charlie@trustvault.local",
        role: Role.USER,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ];
    state.sessions = [
      {
        id: "sess-alice",
        userId: "user-alice",
        tokenHash: hashSessionToken("alice-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
      {
        id: "sess-bob",
        userId: "user-bob",
        tokenHash: hashSessionToken("bob-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
      {
        id: "sess-charlie",
        userId: "user-charlie",
        tokenHash: hashSessionToken("charlie-token"),
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
    ];
  });

  it("uploads a valid document, records UPLOAD audit log, and lists owned/shared docs", async () => {
    const form = new FormData();
    form.append(
      "file",
      new File([Buffer.from("hello trustvault")], "secret.txt", {
        type: "text/plain",
      })
    );
    form.append("title", "Secret Document");

    const uploadReq = new NextRequest("http://localhost/api/documents/upload", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
      body: form,
    });

    const uploadRes = await uploadDocumentPost(uploadReq);
    expect(uploadRes.status).toBe(201);
    const uploadJson = await uploadRes.json();
    expect(uploadJson.document.title).toBe("Secret Document");
    expect(uploadJson.document.storageKey).toBeUndefined();

    const storedDoc = state.documents[0];
    createdStorageKeys.add(storedDoc.storageKey);

    expect(state.auditLogs).toHaveLength(1);
    expect(state.auditLogs[0].action).toBe(AuditAction.UPLOAD);

    const listReq = new NextRequest("http://localhost/api/documents", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
    });
    const listRes = await listDocumentsGet(listReq);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    const listJson = await listRes.json();
    expect(listJson.owned).toHaveLength(1);
    expect(listJson.owned[0].ownerEmail).toBe("alice@trustvault.local");
    expect(listJson.owned[0].shareCount).toBe(0);
    expect(listJson.sharedWithMe).toEqual([]);
  });

  it("rejects disallowed MIME types and oversized uploads", async () => {
    const badMimeForm = new FormData();
    badMimeForm.append(
      "file",
      new File([Buffer.from("<script>alert(1)</script>")], "xss.html", {
        type: "text/html",
      })
    );

    const badMimeRes = await uploadDocumentPost(
      new NextRequest("http://localhost/api/documents/upload", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        body: badMimeForm,
      })
    );
    expect(badMimeRes.status).toBe(400);

    const oversizedForm = new FormData();
    oversizedForm.append(
      "file",
      new File([Buffer.alloc(10 * 1024 * 1024 + 1)], "huge.pdf", {
        type: "application/pdf",
      })
    );

    const oversizedRes = await uploadDocumentPost(
      new NextRequest("http://localhost/api/documents/upload", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        body: oversizedForm,
      })
    );
    expect(oversizedRes.status).toBe(413);
  });

  it("cleans up stored object if DB transaction fails during upload", async () => {
    state.failNextDocumentCreate = true;
    const vaultRoot = path.resolve(process.cwd(), ".vault_storage");
    const beforeFiles = new Set(await fs.readdir(vaultRoot).catch(() => []));

    const form = new FormData();
    form.append(
      "file",
      new File([Buffer.from("orphan-check")], "orphan.txt", {
        type: "text/plain",
      })
    );

    const res = await uploadDocumentPost(
      new NextRequest("http://localhost/api/documents/upload", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        body: form,
      })
    );

    expect(res.status).toBe(500);
    const afterFiles = await fs.readdir(vaultRoot).catch(() => []);
    const leakedFiles = afterFiles.filter((f) => !beforeFiles.has(f));
    expect(leakedFiles).toEqual([]);
  });

  it("enforces share permissions on proxy streaming, logs VIEW/DOWNLOAD, and revokes instantaneously", async () => {
    // 1. Upload doc as Alice
    const form = new FormData();
    form.append(
      "file",
      new File([Buffer.from("%PDF-1.4\nhello")], "contract.pdf", {
        type: "application/pdf",
      })
    );
    const uploadRes = await uploadDocumentPost(
      new NextRequest("http://localhost/api/documents/upload", {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        body: form,
      })
    );
    const { document } = await uploadRes.json();
    createdStorageKeys.add(state.documents[0].storageKey);

    // 2. Prevent self-sharing
    const selfShareRes = await sharePost(
      new NextRequest(`http://localhost/api/documents/${document.id}/share`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=alice-token`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "alice@trustvault.local",
          permission: "VIEW",
        }),
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(selfShareRes.status).toBe(400);

    // 3. Share with Bob as VIEW
    const shareRes = await sharePost(
      new NextRequest(`http://localhost/api/documents/${document.id}/share`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=alice-token`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "bob@trustvault.local",
          permission: "VIEW",
        }),
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(shareRes.status).toBe(200);

    // 4. Bob lists sharedWithMe and sees permission VIEW
    const bobListRes = await listDocumentsGet(
      new NextRequest("http://localhost/api/documents", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` },
      })
    );
    const bobList = await bobListRes.json();
    expect(bobList.sharedWithMe).toHaveLength(1);
    expect(bobList.sharedWithMe[0].permission).toBe("VIEW");

    // 5. Bob can VIEW inline with strict no-cache and nosniff headers
    const viewRes = await contentGet(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/content?disposition=inline`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` } }
      ),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers.get("content-type")).toBe("application/pdf");
    expect(viewRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(viewRes.headers.get("cache-control")).toBe(
      "no-store, no-cache, must-revalidate, private"
    );
    expect(viewRes.headers.get("content-disposition")).toContain("inline;");
    expect(Buffer.from(await viewRes.arrayBuffer()).toString()).toBe(
      "%PDF-1.4\nhello"
    );

    // 6. Bob is blocked from DOWNLOAD (attachment) while VIEW-only
    const blockedDownloadRes = await contentGet(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/content?disposition=attachment`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` } }
      ),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(blockedDownloadRes.status).toBe(403);

    // 7. Upgrade Bob to DOWNLOAD and verify attachment works + logs DOWNLOAD
    const upgradeRes = await sharePost(
      new NextRequest(`http://localhost/api/documents/${document.id}/share`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=alice-token`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "bob@trustvault.local",
          permission: "DOWNLOAD",
        }),
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(upgradeRes.status).toBe(200);

    const downloadRes = await contentGet(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/content?disposition=attachment`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` } }
      ),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-disposition")).toContain(
      "attachment;"
    );

    // 8. Non-owner Bob cannot list shares (MANAGE)
    const bobSharesRes = await sharesGet(
      new NextRequest(`http://localhost/api/documents/${document.id}/shares`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` },
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(bobSharesRes.status).toBe(403);

    // 9. Owner Alice lists shares, then revokes Bob instantaneously
    const aliceSharesRes = await sharesGet(
      new NextRequest(`http://localhost/api/documents/${document.id}/shares`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(aliceSharesRes.status).toBe(200);
    expect((await aliceSharesRes.json()).shares).toHaveLength(1);

    const revokeRes = await revokeShareDelete(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/share/user-bob`,
        {
          method: "DELETE",
          headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        }
      ),
      { params: Promise.resolve({ id: document.id, userId: "user-bob" }) }
    );
    expect(revokeRes.status).toBe(200);

    // Revoking again returns 404
    const revokeAgainRes = await revokeShareDelete(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/share/user-bob`,
        {
          method: "DELETE",
          headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
        }
      ),
      { params: Promise.resolve({ id: document.id, userId: "user-bob" }) }
    );
    expect(revokeAgainRes.status).toBe(404);

    // Bob's access is immediately terminated (404, matching unshared user)
    const bobAfterRevoke = await contentGet(
      new NextRequest(
        `http://localhost/api/documents/${document.id}/content?disposition=inline`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=bob-token` } }
      ),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(bobAfterRevoke.status).toBe(404);

    // 10. Owner deletes document; binary removed & AuditLog preserved with DELETE
    const storageKey = state.documents[0].storageKey;
    const deleteRes = await deleteDocumentDelete(
      new NextRequest(`http://localhost/api/documents/${document.id}`, {
        method: "DELETE",
        headers: { cookie: `${SESSION_COOKIE_NAME}=alice-token` },
      }),
      { params: Promise.resolve({ id: document.id }) }
    );
    expect(deleteRes.status).toBe(200);
    expect(state.documents).toHaveLength(0);
    await expect(getObject(storageKey)).rejects.toThrow(
      StorageObjectNotFoundError
    );

    const actions = state.auditLogs.map((l) => l.action);
    expect(actions).toEqual([
      AuditAction.UPLOAD,
      AuditAction.SHARE,
      AuditAction.VIEW,
      AuditAction.SHARE,
      AuditAction.DOWNLOAD,
      AuditAction.REVOKE,
      AuditAction.DELETE,
    ]);
  });
});
