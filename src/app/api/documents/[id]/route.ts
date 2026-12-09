import { NextRequest, NextResponse } from "next/server";
import { AuditAction } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import { authorizeDocumentAccess } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import { deleteObject } from "@/lib/storage";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { id } = await context.params;
  const viewAuthz = await authorizeDocumentAccess(
    auth.session.user.id,
    id,
    "VIEW"
  );
  if (!viewAuthz.allowed) {
    return NextResponse.json(
      { error: viewAuthz.error },
      { status: viewAuthz.status, headers: NO_STORE_HEADERS }
    );
  }

  const canManage =
    viewAuthz.reason === "OWNER" || viewAuthz.reason === "ADMIN";
  const canDownload =
    canManage ||
    (await authorizeDocumentAccess(auth.session.user.id, id, "DOWNLOAD"))
      .allowed;

  const owner = await prisma.user.findUnique({
    where: { id: viewAuthz.document.ownerId },
    select: { email: true },
  });

  return NextResponse.json(
    {
      document: {
        id: viewAuthz.document.id,
        ownerId: viewAuthz.document.ownerId,
        ownerEmail: owner?.email ?? "unknown",
        title: viewAuthz.document.title,
        originalFilename: viewAuthz.document.originalFilename,
        mimeType: viewAuthz.document.mimeType,
        sizeBytes: viewAuthz.document.sizeBytes,
        createdAt: viewAuthz.document.createdAt,
      },
      permissions: {
        canView: true,
        canDownload,
        canManage,
        accessReason: viewAuthz.reason,
      },
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { id } = await context.params;
  const authz = await authorizeDocumentAccess(
    auth.session.user.id,
    id,
    "MANAGE"
  );
  if (!authz.allowed) {
    return NextResponse.json(
      { error: authz.error },
      { status: authz.status }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.documentShare.deleteMany({
      where: { documentId: id },
    });

    await tx.document.delete({
      where: { id },
    });

    await createAuditLog({
      actorId: auth.session.user.id,
      action: AuditAction.DELETE,
      documentId: id,
      metadata: {
        title: authz.document.title,
        originalFilename: authz.document.originalFilename,
        mimeType: authz.document.mimeType,
        sizeBytes: authz.document.sizeBytes,
      },
      tx,
    });
  });

  await deleteObject(authz.document.storageKey).catch((error) => {
    console.error(
      `Failed to delete storage object ${authz.document.storageKey}:`,
      error
    );
  });

  return NextResponse.json({ success: true }, { status: 200 });
}
