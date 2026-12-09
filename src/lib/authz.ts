import { Role, SharePermission } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export type DocumentAction = "VIEW" | "DOWNLOAD" | "MANAGE";

export interface AuthorizedDocument {
  id: string;
  ownerId: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: Date;
}

export interface AuthzSuccess {
  allowed: true;
  status: 200;
  reason: "OWNER" | "ADMIN" | "SHARED";
  user: {
    id: string;
    role: Role;
  };
  document: AuthorizedDocument;
}

export interface AuthzFailure {
  allowed: false;
  status: 403 | 404;
  error: string;
}

export type AuthzResult = AuthzSuccess | AuthzFailure;

const NOT_FOUND_FAILURE: AuthzFailure = {
  allowed: false,
  status: 404,
  error: "Document not found",
};

const FORBIDDEN_FAILURE: AuthzFailure = {
  allowed: false,
  status: 403,
  error: "Forbidden",
};

/**
 * Single source of truth for document-level authorization.
 *
 * - Owners and ADMINs pass VIEW, DOWNLOAD, and MANAGE.
 * - Shared users with DOWNLOAD permission pass VIEW and DOWNLOAD, and fail MANAGE.
 * - Shared users with VIEW permission pass VIEW only, and fail DOWNLOAD and MANAGE.
 * - Unauthenticated users, non-existent documents, or unshared users fail
 *   consistently without leaking document existence.
 */
export async function authorizeDocumentAccess(
  userId: string | null | undefined,
  documentId: string | null | undefined,
  requiredAction: DocumentAction
): Promise<AuthzResult> {
  if (!userId || typeof userId !== "string" || userId.trim() === "") {
    return FORBIDDEN_FAILURE;
  }

  if (
    !documentId ||
    typeof documentId !== "string" ||
    documentId.trim() === ""
  ) {
    return NOT_FOUND_FAILURE;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true },
  });

  if (!user) {
    return FORBIDDEN_FAILURE;
  }

  const document = await prisma.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      ownerId: true,
      title: true,
      originalFilename: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
      createdAt: true,
      shares: {
        where: { sharedWithUserId: user.id },
        select: { permission: true },
        take: 1,
      },
    },
  });

  if (!document) {
    return NOT_FOUND_FAILURE;
  }

  const { shares, ...docData } = document;

  if (user.role === Role.ADMIN) {
    return {
      allowed: true,
      status: 200,
      reason: "ADMIN",
      user,
      document: docData,
    };
  }

  if (docData.ownerId === user.id) {
    return {
      allowed: true,
      status: 200,
      reason: "OWNER",
      user,
      document: docData,
    };
  }

  const share = shares[0];
  if (!share) {
    // Return the exact same failure as a missing document to prevent enumeration.
    return NOT_FOUND_FAILURE;
  }

  if (requiredAction === "MANAGE") {
    return FORBIDDEN_FAILURE;
  }

  if (requiredAction === "DOWNLOAD") {
    if (share.permission === SharePermission.DOWNLOAD) {
      return {
        allowed: true,
        status: 200,
        reason: "SHARED",
        user,
        document: docData,
      };
    }
    return FORBIDDEN_FAILURE;
  }

  if (requiredAction === "VIEW") {
    if (
      share.permission === SharePermission.VIEW ||
      share.permission === SharePermission.DOWNLOAD
    ) {
      return {
        allowed: true,
        status: 200,
        reason: "SHARED",
        user,
        document: docData,
      };
    }
  }

  return FORBIDDEN_FAILURE;
}
