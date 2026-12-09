import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { AuditAction, Role } from "@/generated/prisma/client";
import { verifyAuditChain } from "@/lib/audit";
import { SESSION_COOKIE_NAME } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deleteObject, getObject } from "@/lib/storage";
import { GET as auditGet } from "@/app/api/audit/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as signupPost } from "@/app/api/auth/signup/route";
import { GET as listDocumentsGet } from "@/app/api/documents/route";
import { POST as uploadDocumentPost } from "@/app/api/documents/upload/route";
import {
  DELETE as deleteDocumentDelete,
  GET as getDocumentDetailGet,
} from "@/app/api/documents/[id]/route";
import { GET as contentGet } from "@/app/api/documents/[id]/content/route";
import { POST as sharePost } from "@/app/api/documents/[id]/share/route";
import { DELETE as revokeShareDelete } from "@/app/api/documents/[id]/share/[userId]/route";

const TRACKED_STORAGE_KEYS = new Set<string>();

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/trustvault_session=([^;]+)/);
  if (!match) {
    throw new Error(`Missing session cookie in header: ${setCookie}`);
  }
  return `${SESSION_COOKIE_NAME}=${match[1]}`;
}

async function resetDatabase() {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE "audit_logs", "document_shares", "documents", "sessions", "users" RESTART IDENTITY CASCADE`
  );
}

async function cleanupTrackedStorage() {
  for (const key of TRACKED_STORAGE_KEYS) {
    await deleteObject(key).catch(() => {});
  }
  TRACKED_STORAGE_KEYS.clear();

  const vaultRoot = path.resolve(process.cwd(), ".vault_storage");
  const remaining = await fs.readdir(vaultRoot).catch(() => []);
  if (remaining.length === 0) {
    await fs.rmdir(vaultRoot).catch(() => {});
  }
}

async function signupUser(email: string, password = "StrongPassword123!") {
  const res = await signupPost(
    new Request("http://localhost/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
  );
  if (res.status !== 201) {
    throw new Error(`Signup failed for ${email}: ${res.status}`);
  }
  const body = (await res.json()) as {
    user: { id: string; email: string; role: Role };
  };
  const cookie = extractSessionCookie(res);
  return { user: body.user, cookie };
}

async function loginUser(email: string, password = "StrongPassword123!") {
  const res = await loginPost(
    new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    })
  );
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status}`);
  }
  const body = (await res.json()) as {
    user: { id: string; email: string; role: Role };
  };
  const cookie = extractSessionCookie(res);
  return { user: body.user, cookie };
}

async function uploadDocument(
  cookie: string,
  options: {
    filename: string;
    title: string;
    mimeType: string;
    content: Buffer;
  }
) {
  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array(options.content)], options.filename, {
      type: options.mimeType,
    })
  );
  form.append("title", options.title);

  const res = await uploadDocumentPost(
    new NextRequest("http://localhost/api/documents/upload", {
      method: "POST",
      headers: { cookie },
      body: form,
    })
  );
  if (res.status !== 201) {
    throw new Error(`Upload failed: ${res.status}`);
  }
  const body = (await res.json()) as {
    document: { id: string; title: string; originalFilename: string };
  };

  const dbDoc = await prisma.document.findUnique({
    where: { id: body.document.id },
    select: { storageKey: true },
  });
  if (dbDoc) {
    TRACKED_STORAGE_KEYS.add(dbDoc.storageKey);
  }

  return body.document;
}

describe("TrustVault Adversarial Security Integration Suite (G1-G5)", () => {
  beforeAll(async () => {
    await resetDatabase();
  });

  beforeEach(async () => {
    await cleanupTrackedStorage();
    await resetDatabase();
  });

  afterAll(async () => {
    await cleanupTrackedStorage();
    await resetDatabase();

    // Restore standard seeded accounts so local dev database stays usable
    const adminHash = await bcrypt.hash("AdminPass123!", 12);
    const userHash = await bcrypt.hash("UserPass123!", 12);
    await prisma.user.createMany({
      data: [
        {
          email: "admin@trustvault.local",
          passwordHash: adminHash,
          role: Role.ADMIN,
        },
        {
          email: "alice@trustvault.local",
          passwordHash: userHash,
          role: Role.USER,
        },
        {
          email: "bob@trustvault.local",
          passwordHash: userHash,
          role: Role.USER,
        },
      ],
    });
    await prisma.$disconnect();
  });

  it(
    "G1 (No Unauthorised Access): returns identical 404 for unshared user and non-existent CUID, and 401 when unauthenticated",
    async () => {
      const alice = await signupUser("alice-g1@trustvault.local");
      const bob = await signupUser("bob-g1@trustvault.local");

      const secretBytes = Buffer.from("TOP_SECRET_G1_PAYLOAD");
      const doc = await uploadDocument(alice.cookie, {
        filename: "board-memo.pdf",
        title: "Board Memo",
        mimeType: "application/pdf",
        content: secretBytes,
      });

      const nonexistentCuid = "cm00000000000000000000000";

      // Unshared User B probing User A's document vs non-existent document
      const metaReal = await getDocumentDetailGet(
        new NextRequest(`http://localhost/api/documents/${doc.id}`, {
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      const metaFake = await getDocumentDetailGet(
        new NextRequest(`http://localhost/api/documents/${nonexistentCuid}`, {
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ id: nonexistentCuid }) }
      );

      expect(metaReal.status).toBe(404);
      expect(metaFake.status).toBe(404);
      expect(await metaReal.json()).toEqual(await metaFake.json());

      const inlineReal = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=inline`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      const inlineFake = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${nonexistentCuid}/content?disposition=inline`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: nonexistentCuid }) }
      );

      expect(inlineReal.status).toBe(404);
      expect(inlineFake.status).toBe(404);
      expect(await inlineReal.json()).toEqual(await inlineFake.json());

      const attachReal = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=attachment`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      const attachFake = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${nonexistentCuid}/content?disposition=attachment`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: nonexistentCuid }) }
      );

      expect(attachReal.status).toBe(404);
      expect(attachFake.status).toBe(404);
      expect(await attachReal.json()).toEqual(await attachFake.json());

      // Unauthenticated requests return 401 across metadata and content routes
      const unauthMeta = await getDocumentDetailGet(
        new NextRequest(`http://localhost/api/documents/${doc.id}`),
        { params: Promise.resolve({ id: doc.id }) }
      );
      const unauthInline = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=inline`
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      const unauthAttach = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=attachment`
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );

      expect(unauthMeta.status).toBe(401);
      expect(unauthInline.status).toBe(401);
      expect(unauthAttach.status).toBe(401);
    },
    30000
  );

  it(
    "G2 (Immediate Revocation): replaying exact request after share revocation returns 404 with strict no-cache headers",
    async () => {
      const alice = await signupUser("alice-g2@trustvault.local");
      const bob = await signupUser("bob-g2@trustvault.local");

      const secretBytes = Buffer.from("REVOCABLE_DOCUMENT_BYTES_G2");
      const doc = await uploadDocument(alice.cookie, {
        filename: "deal-terms.txt",
        title: "Deal Terms",
        mimeType: "text/plain",
        content: secretBytes,
      });

      const shareRes = await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: bob.user.email,
            permission: "DOWNLOAD",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(shareRes.status).toBe(200);

      // User B fetches content cleanly before revocation
      const targetUrl = `http://localhost/api/documents/${doc.id}/content?disposition=attachment`;
      const beforeRevokeRes = await contentGet(
        new NextRequest(targetUrl, { headers: { cookie: bob.cookie } }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(beforeRevokeRes.status).toBe(200);
      expect(beforeRevokeRes.headers.get("cache-control")).toBe(
        "no-store, no-cache, must-revalidate, private"
      );
      const downloadedBytes = Buffer.from(await beforeRevokeRes.arrayBuffer());
      expect(downloadedBytes.equals(secretBytes)).toBe(true);

      // User A immediately revokes User B's share
      const revokeRes = await revokeShareDelete(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/share/${bob.user.id}`,
          {
            method: "DELETE",
            headers: { cookie: alice.cookie },
          }
        ),
        { params: Promise.resolve({ id: doc.id, userId: bob.user.id }) }
      );
      expect(revokeRes.status).toBe(200);

      // User B immediately replays the exact same URL & session cookie
      const replayRes = await contentGet(
        new NextRequest(targetUrl, { headers: { cookie: bob.cookie } }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(replayRes.status).toBe(404);
      expect(replayRes.headers.get("cache-control")).toBe(
        "no-store, no-cache, must-revalidate, private"
      );

      // Shared list also reflects instant removal
      const bobListRes = await listDocumentsGet(
        new NextRequest("http://localhost/api/documents", {
          headers: { cookie: bob.cookie },
        })
      );
      const bobList = (await bobListRes.json()) as {
        sharedWithMe: unknown[];
      };
      expect(bobList.sharedWithMe).toEqual([]);
    },
    30000
  );

  it(
    "G3 (Strict Permission Enforcement): blocks ?disposition=attachment and self-escalation via /share for VIEW-only recipients",
    async () => {
      const alice = await signupUser("alice-g3@trustvault.local");
      const bob = await signupUser("bob-g3@trustvault.local");

      const secretBytes = Buffer.from("VIEW_ONLY_CONFIDENTIAL_CONTENT");
      const doc = await uploadDocument(alice.cookie, {
        filename: "roadmap.txt",
        title: "Roadmap",
        mimeType: "text/plain",
        content: secretBytes,
      });

      await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: bob.user.email,
            permission: "VIEW",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );

      // Inline viewing succeeds
      const inlineRes = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=inline`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(inlineRes.status).toBe(200);
      expect(Buffer.from(await inlineRes.arrayBuffer()).equals(secretBytes)).toBe(
        true
      );

      // Direct query parameter tampering to disposition=attachment is blocked with 403
      const attachmentBypassRes = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=attachment`,
          { headers: { cookie: bob.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(attachmentBypassRes.status).toBe(403);

      // Self-escalation via POST /api/documents/[id]/share is blocked with 403
      const selfEscalateRes = await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: bob.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: bob.user.email,
            permission: "DOWNLOAD",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(selfEscalateRes.status).toBe(403);

      // Confirm share permission in DB was NOT escalated
      const dbShare = await prisma.documentShare.findUnique({
        where: {
          documentId_sharedWithUserId: {
            documentId: doc.id,
            sharedWithUserId: bob.user.id,
          },
        },
      });
      expect(dbShare?.permission).toBe("VIEW");
    },
    30000
  );

  it(
    "G4 (Owners Only): collaborator with DOWNLOAD permission cannot revoke other shares or delete the document",
    async () => {
      const alice = await signupUser("alice-g4@trustvault.local");
      const bob = await signupUser("bob-g4@trustvault.local");
      const charlie = await signupUser("charlie-g4@trustvault.local");

      const doc = await uploadDocument(alice.cookie, {
        filename: "finances.pdf",
        title: "Finances",
        mimeType: "application/pdf",
        content: Buffer.from("%PDF-1.4\nG4"),
      });

      await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: bob.user.email,
            permission: "DOWNLOAD",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );

      await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: charlie.user.email,
            permission: "VIEW",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );

      // Collaborator Bob tries to revoke Charlie's share -> 403
      const hijackRevokeRes = await revokeShareDelete(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/share/${charlie.user.id}`,
          {
            method: "DELETE",
            headers: { cookie: bob.cookie },
          }
        ),
        { params: Promise.resolve({ id: doc.id, userId: charlie.user.id }) }
      );
      expect(hijackRevokeRes.status).toBe(403);

      // Collaborator Bob tries to delete Alice's document -> 403
      const hijackDeleteRes = await deleteDocumentDelete(
        new NextRequest(`http://localhost/api/documents/${doc.id}`, {
          method: "DELETE",
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(hijackDeleteRes.status).toBe(403);

      // Verify document, both shares, and stored binary remain intact
      const dbDoc = await prisma.document.findUnique({
        where: { id: doc.id },
        include: { shares: true },
      });
      expect(dbDoc).not.toBeNull();
      expect(dbDoc?.shares).toHaveLength(2);
      const bytes = await getObject(dbDoc!.storageKey);
      expect(bytes.toString()).toBe("%PDF-1.4\nG4");
    },
    30000
  );

  it(
    "G5 (Complete, Append-Only, Tamper-Evident Audit Trail): logs full lifecycle and detects raw SQL tampering with exact brokenAtId",
    async () => {
      const alice = await signupUser("alice-g5@trustvault.local");
      const bob = await signupUser("bob-g5@trustvault.local");
      const bobLogin = await loginUser("bob-g5@trustvault.local");

      const doc = await uploadDocument(alice.cookie, {
        filename: "audit-target.txt",
        title: "Audit Target",
        mimeType: "text/plain",
        content: Buffer.from("audit-lifecycle-bytes"),
      });

      await sharePost(
        new NextRequest(`http://localhost/api/documents/${doc.id}/share`, {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: bob.user.email,
            permission: "DOWNLOAD",
          }),
        }),
        { params: Promise.resolve({ id: doc.id }) }
      );

      // VIEW
      const viewRes = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=inline`,
          { headers: { cookie: bobLogin.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(viewRes.status).toBe(200);

      // DOWNLOAD
      const downloadRes = await contentGet(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/content?disposition=attachment`,
          { headers: { cookie: bobLogin.cookie } }
        ),
        { params: Promise.resolve({ id: doc.id }) }
      );
      expect(downloadRes.status).toBe(200);

      // REVOKE
      const revokeRes = await revokeShareDelete(
        new NextRequest(
          `http://localhost/api/documents/${doc.id}/share/${bob.user.id}`,
          {
            method: "DELETE",
            headers: { cookie: alice.cookie },
          }
        ),
        { params: Promise.resolve({ id: doc.id, userId: bob.user.id }) }
      );
      expect(revokeRes.status).toBe(200);

      const logs = await prisma.auditLog.findMany({ orderBy: { id: "asc" } });
      expect(
        logs.map((l) => ({
          action: l.action,
          actorId: l.actorId,
          documentId: l.documentId,
        }))
      ).toEqual([
        { action: AuditAction.LOGIN, actorId: alice.user.id, documentId: null },
        { action: AuditAction.LOGIN, actorId: bob.user.id, documentId: null },
        { action: AuditAction.LOGIN, actorId: bob.user.id, documentId: null },
        {
          action: AuditAction.UPLOAD,
          actorId: alice.user.id,
          documentId: doc.id,
        },
        {
          action: AuditAction.SHARE,
          actorId: alice.user.id,
          documentId: doc.id,
        },
        { action: AuditAction.VIEW, actorId: bob.user.id, documentId: doc.id },
        {
          action: AuditAction.DOWNLOAD,
          actorId: bob.user.id,
          documentId: doc.id,
        },
        {
          action: AuditAction.REVOKE,
          actorId: alice.user.id,
          documentId: doc.id,
        },
      ]);

      const validCheck = await verifyAuditChain();
      expect(validCheck).toEqual({
        valid: true,
        totalRecords: 8,
        headHash: logs[7].rowHash,
      });

      // Verify GET /api/audit reports valid chain for Alice
      const auditApiRes = await auditGet(
        new NextRequest("http://localhost/api/audit", {
          headers: { cookie: alice.cookie },
        })
      );
      expect(auditApiRes.status).toBe(200);
      const auditApiBody = (await auditApiRes.json()) as {
        verification: { valid: boolean; totalRecords: number };
      };
      expect(auditApiBody.verification.valid).toBe(true);
      expect(auditApiBody.verification.totalRecords).toBe(8);

      // 1) Raw SQL tampering of `action` on row #6 (Bob's VIEW -> DOWNLOAD)
      const viewRow = logs[5];
      await prisma.$executeRaw`
        UPDATE "audit_logs" SET "action" = 'DOWNLOAD'::"AuditAction" WHERE "id" = ${viewRow.id}
      `;

      const tamperedActionCheck = await verifyAuditChain();
      expect(tamperedActionCheck.valid).toBe(false);
      expect(tamperedActionCheck.brokenAtId).toBe(viewRow.id);

      // Verify GET /api/audit surfaces the exact brokenAtId
      const tamperedAuditApiRes = await auditGet(
        new NextRequest("http://localhost/api/audit", {
          headers: { cookie: alice.cookie },
        })
      );
      const tamperedAuditApiBody = (await tamperedAuditApiRes.json()) as {
        verification: { valid: boolean; brokenAtId?: number };
      };
      expect(tamperedAuditApiBody.verification.valid).toBe(false);
      expect(tamperedAuditApiBody.verification.brokenAtId).toBe(viewRow.id);

      // Restore row #6 action and verify chain recovers
      await prisma.$executeRaw`
        UPDATE "audit_logs" SET "action" = 'VIEW'::"AuditAction" WHERE "id" = ${viewRow.id}
      `;
      expect((await verifyAuditChain()).valid).toBe(true);

      // 2) Raw SQL tampering of `metadata` on row #4 (UPLOAD)
      const uploadRow = logs[3];
      await prisma.$executeRaw`
        UPDATE "audit_logs" SET "metadata" = '{"tampered":true}'::jsonb WHERE "id" = ${uploadRow.id}
      `;
      const tamperedMetaCheck = await verifyAuditChain();
      expect(tamperedMetaCheck.valid).toBe(false);
      expect(tamperedMetaCheck.brokenAtId).toBe(uploadRow.id);

      // Restore metadata and verify chain recovers
      await prisma.$executeRaw`
        UPDATE "audit_logs" SET "metadata" = ${JSON.stringify(uploadRow.metadata)}::jsonb WHERE "id" = ${uploadRow.id}
      `;
      expect((await verifyAuditChain()).valid).toBe(true);

      // 3) Raw SQL deletion of middle row #5 (SHARE) -> breaks linkage at row #6
      const shareRow = logs[4];
      await prisma.$executeRaw`
        DELETE FROM "audit_logs" WHERE "id" = ${shareRow.id}
      `;
      const deletedRowCheck = await verifyAuditChain();
      expect(deletedRowCheck.valid).toBe(false);
      expect(deletedRowCheck.brokenAtId).toBe(viewRow.id);
    },
    30000
  );
});
