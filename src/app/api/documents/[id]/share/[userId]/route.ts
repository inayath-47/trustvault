import { NextRequest, NextResponse } from "next/server";
import { AuditAction } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import { authorizeDocumentAccess } from "@/lib/authz";
import { prisma } from "@/lib/prisma";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string; userId: string }> }
) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { id, userId: targetUserId } = await context.params;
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

  const revoked = await prisma.$transaction(async (tx) => {
    const existingShare = await tx.documentShare.findUnique({
      where: {
        documentId_sharedWithUserId: {
          documentId: id,
          sharedWithUserId: targetUserId,
        },
      },
      select: {
        id: true,
        permission: true,
        sharedWithUser: {
          select: { email: true },
        },
      },
    });

    if (!existingShare) {
      return null;
    }

    await tx.documentShare.delete({
      where: { id: existingShare.id },
    });

    await createAuditLog({
      actorId: auth.session.user.id,
      action: AuditAction.REVOKE,
      documentId: id,
      metadata: {
        targetUserId,
        targetEmail: existingShare.sharedWithUser.email,
        previousPermission: existingShare.permission,
      },
      tx,
    });

    return existingShare;
  });

  if (!revoked) {
    return NextResponse.json(
      { error: "Share not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({ success: true }, { status: 200 });
}
