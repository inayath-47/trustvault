import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role, SharePermission } from "@/generated/prisma/client";
import { authorizeDocumentAccess, type DocumentAction } from "@/lib/authz";

interface MockUser {
  id: string;
  role: Role;
}

interface MockShare {
  documentId: string;
  sharedWithUserId: string;
  permission: SharePermission;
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

const USERS: MockUser[] = [
  { id: "admin-1", role: Role.ADMIN },
  { id: "owner-1", role: Role.USER },
  { id: "shared-download-1", role: Role.USER },
  { id: "shared-view-1", role: Role.USER },
  { id: "unshared-1", role: Role.USER },
];

const DOCUMENTS: MockDocument[] = [
  {
    id: "doc-1",
    ownerId: "owner-1",
    title: "Q4 Security Audit",
    originalFilename: "q4-audit.pdf",
    mimeType: "application/pdf",
    sizeBytes: 102400,
    storageKey: "vault/doc-1.enc",
    createdAt: new Date("2026-01-15T10:00:00.000Z"),
  },
  {
    id: "doc-2",
    ownerId: "unshared-1",
    title: "Personal Notes",
    originalFilename: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 512,
    storageKey: "vault/doc-2.enc",
    createdAt: new Date("2026-01-16T10:00:00.000Z"),
  },
];

const SHARES: MockShare[] = [
  {
    documentId: "doc-1",
    sharedWithUserId: "shared-download-1",
    permission: SharePermission.DOWNLOAD,
  },
  {
    documentId: "doc-1",
    sharedWithUserId: "shared-view-1",
    permission: SharePermission.VIEW,
  },
  {
    documentId: "doc-2",
    sharedWithUserId: "shared-view-1",
    permission: SharePermission.DOWNLOAD,
  },
];

const { mockUserFindUnique, mockDocumentFindUnique } = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockDocumentFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: mockUserFindUnique,
    },
    document: {
      findUnique: mockDocumentFindUnique,
    },
  },
}));

const ALL_ACTIONS: DocumentAction[] = ["VIEW", "DOWNLOAD", "MANAGE"];

describe("authorizeDocumentAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockUserFindUnique.mockImplementation(
      async (args: { where: { id: string } }) => {
        const user = USERS.find((u) => u.id === args.where.id);
        return user ? { id: user.id, role: user.role } : null;
      }
    );

    mockDocumentFindUnique.mockImplementation(
      async (args: {
        where: { id: string };
        select: {
          shares: {
            where: { sharedWithUserId: string };
          };
        };
      }) => {
        const doc = DOCUMENTS.find((d) => d.id === args.where.id);
        if (!doc) return null;

        const targetUserId = args.select.shares.where.sharedWithUserId;
        const matchingShares = SHARES.filter(
          (s) =>
            s.documentId === doc.id && s.sharedWithUserId === targetUserId
        ).map((s) => ({ permission: s.permission }));

        return {
          ...doc,
          shares: matchingShares,
        };
      }
    );
  });

  describe("full role & permission matrix on existing document", () => {
    it.each<{
      label: string;
      userId: string;
      action: DocumentAction;
      expectedAllowed: boolean;
      expectedStatus: 200 | 403 | 404;
      expectedReason?: "OWNER" | "ADMIN" | "SHARED";
    }>([
      // ADMIN (non-owner)
      {
        label: "ADMIN passes VIEW",
        userId: "admin-1",
        action: "VIEW",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "ADMIN",
      },
      {
        label: "ADMIN passes DOWNLOAD",
        userId: "admin-1",
        action: "DOWNLOAD",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "ADMIN",
      },
      {
        label: "ADMIN passes MANAGE",
        userId: "admin-1",
        action: "MANAGE",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "ADMIN",
      },

      // OWNER
      {
        label: "OWNER passes VIEW",
        userId: "owner-1",
        action: "VIEW",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "OWNER",
      },
      {
        label: "OWNER passes DOWNLOAD",
        userId: "owner-1",
        action: "DOWNLOAD",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "OWNER",
      },
      {
        label: "OWNER passes MANAGE",
        userId: "owner-1",
        action: "MANAGE",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "OWNER",
      },

      // Shared with DOWNLOAD permission
      {
        label: "DOWNLOAD-shared user passes VIEW",
        userId: "shared-download-1",
        action: "VIEW",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "SHARED",
      },
      {
        label: "DOWNLOAD-shared user passes DOWNLOAD",
        userId: "shared-download-1",
        action: "DOWNLOAD",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "SHARED",
      },
      {
        label: "DOWNLOAD-shared user fails MANAGE",
        userId: "shared-download-1",
        action: "MANAGE",
        expectedAllowed: false,
        expectedStatus: 403,
      },

      // Shared with VIEW permission
      {
        label: "VIEW-shared user passes VIEW",
        userId: "shared-view-1",
        action: "VIEW",
        expectedAllowed: true,
        expectedStatus: 200,
        expectedReason: "SHARED",
      },
      {
        label: "VIEW-shared user fails DOWNLOAD",
        userId: "shared-view-1",
        action: "DOWNLOAD",
        expectedAllowed: false,
        expectedStatus: 403,
      },
      {
        label: "VIEW-shared user fails MANAGE",
        userId: "shared-view-1",
        action: "MANAGE",
        expectedAllowed: false,
        expectedStatus: 403,
      },

      // Unshared user
      {
        label: "Unshared user fails VIEW",
        userId: "unshared-1",
        action: "VIEW",
        expectedAllowed: false,
        expectedStatus: 404,
      },
      {
        label: "Unshared user fails DOWNLOAD",
        userId: "unshared-1",
        action: "DOWNLOAD",
        expectedAllowed: false,
        expectedStatus: 404,
      },
      {
        label: "Unshared user fails MANAGE",
        userId: "unshared-1",
        action: "MANAGE",
        expectedAllowed: false,
        expectedStatus: 404,
      },
    ])(
      "$label",
      async ({
        userId,
        action,
        expectedAllowed,
        expectedStatus,
        expectedReason,
      }) => {
        const result = await authorizeDocumentAccess(userId, "doc-1", action);

        expect(result.allowed).toBe(expectedAllowed);
        expect(result.status).toBe(expectedStatus);

        if (result.allowed) {
          expect(result.reason).toBe(expectedReason);
          expect(result.document.id).toBe("doc-1");
          expect(result.user.id).toBe(userId);
        }
      }
    );
  });

  describe("unauthenticated, unknown user, and missing document handling", () => {
    it.each(ALL_ACTIONS)(
      "denies unauthenticated user (null/undefined/empty) for %s without querying documents",
      async (action) => {
        for (const badUserId of [null, undefined, "", "   "]) {
          const onExisting = await authorizeDocumentAccess(
            badUserId,
            "doc-1",
            action
          );
          const onMissing = await authorizeDocumentAccess(
            badUserId,
            "nonexistent-doc",
            action
          );

          expect(onExisting).toEqual({
            allowed: false,
            status: 403,
            error: "Forbidden",
          });
          expect(onExisting).toEqual(onMissing);
        }

        expect(mockDocumentFindUnique).not.toHaveBeenCalled();
      }
    );

    it.each(ALL_ACTIONS)(
      "denies unknown user ID for %s without querying documents",
      async (action) => {
        const onExisting = await authorizeDocumentAccess(
          "unknown-user-id",
          "doc-1",
          action
        );
        const onMissing = await authorizeDocumentAccess(
          "unknown-user-id",
          "nonexistent-doc",
          action
        );

        expect(onExisting).toEqual({
          allowed: false,
          status: 403,
          error: "Forbidden",
        });
        expect(onExisting).toEqual(onMissing);
        expect(mockDocumentFindUnique).not.toHaveBeenCalled();
      }
    );

    it.each(ALL_ACTIONS)(
      "denies every role (including ADMIN and OWNER) when document does not exist for %s",
      async (action) => {
        for (const user of USERS) {
          const result = await authorizeDocumentAccess(
            user.id,
            "nonexistent-doc",
            action
          );
          expect(result).toEqual({
            allowed: false,
            status: 404,
            error: "Document not found",
          });
        }
      }
    );

    it.each(ALL_ACTIONS)(
      "denies empty/null/undefined documentId consistently for %s",
      async (action) => {
        for (const badDocId of [null, undefined, "", "   "]) {
          const result = await authorizeDocumentAccess(
            "admin-1",
            badDocId,
            action
          );
          expect(result).toEqual({
            allowed: false,
            status: 404,
            error: "Document not found",
          });
        }
      }
    );

    it.each(ALL_ACTIONS)(
      "does not leak document existence between unshared user and missing document for %s",
      async (action) => {
        const unsharedExisting = await authorizeDocumentAccess(
          "unshared-1",
          "doc-1",
          action
        );
        const unsharedMissing = await authorizeDocumentAccess(
          "unshared-1",
          "nonexistent-doc",
          action
        );

        expect(unsharedExisting).toEqual(unsharedMissing);
        expect(unsharedExisting.allowed).toBe(false);
        expect([403, 404]).toContain(unsharedExisting.status);
      }
    );

    it("scopes share permissions strictly per document", async () => {
      // shared-view-1 has DOWNLOAD on doc-2, but only VIEW on doc-1
      const doc1Download = await authorizeDocumentAccess(
        "shared-view-1",
        "doc-1",
        "DOWNLOAD"
      );
      const doc2Download = await authorizeDocumentAccess(
        "shared-view-1",
        "doc-2",
        "DOWNLOAD"
      );

      expect(doc1Download).toEqual({
        allowed: false,
        status: 403,
        error: "Forbidden",
      });
      expect(doc2Download.allowed).toBe(true);
      expect(doc2Download.status).toBe(200);
    });
  });
});
