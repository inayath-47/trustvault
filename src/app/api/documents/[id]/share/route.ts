import { NextRequest, NextResponse } from "next/server";
import { AuditAction, SharePermission } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import { authorizeDocumentAccess } from "@/lib/authz";
import { prisma } from "@/lib/prisma";

export async function POST(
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Request body must be a JSON object" },
      { status: 400 }
    );
  }

  const { email, permission } = body as Record<string, unknown>;
  if (typeof email !== "string" || email.trim().length === 0) {
    return NextResponse.json(
      { error: "Recipient email is required" },
      { status: 400 }
    );
  }

  if (
    permission !== SharePermission.VIEW &&
    permission !== SharePermission.DOWNLOAD
  ) {
    return NextResponse.json(
      { error: "Permission must be 'VIEW' or 'DOWNLOAD'" },
      { status: 400 }
    );
  }

  const normalizedEmail = email.trim().toLowerCase();
  const recipient = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true, email: true },
  });

  if (!recipient) {
    return NextResponse.json(
      { error: "Recipient user not found" },
      { status: 404 }
    );
  }

  if (recipient.id === auth.session.user.id) {
    return NextResponse.json(
      { error: "Cannot share a document with yourself" },
      { status: 400 }
    );
  }

  if (recipient.id === authz.document.ownerId) {
    return NextResponse.json(
      { error: "Cannot share a document with its owner" },
      { status: 400 }
    );
  }

  const share = await prisma.$transaction(async (tx) => {
    const upserted = await tx.documentShare.upsert({
      where: {
        documentId_sharedWithUserId: {
          documentId: id,
          sharedWithUserId: recipient.id,
        },
      },
      update: {
        permission,
        grantedBy: auth.session.user.id,
      },
      create: {
        documentId: id,
        sharedWithUserId: recipient.id,
        permission,
        grantedBy: auth.session.user.id,
      },
      select: {
        id: true,
        documentId: true,
        sharedWithUserId: true,
        permission: true,
        grantedBy: true,
        createdAt: true,
      },
    });

    await createAuditLog({
      actorId: auth.session.user.id,
      action: AuditAction.SHARE,
      documentId: id,
      metadata: {
        targetUserId: recipient.id,
        targetEmail: recipient.email,
        permission,
      },
      tx,
    });

    return upserted;
  });

  return NextResponse.json(
    {
      share: {
        id: share.id,
        documentId: share.documentId,
        userId: share.sharedWithUserId,
        email: recipient.email,
        permission: share.permission,
        grantedBy: share.grantedBy,
        createdAt: share.createdAt,
      },
    },
    { status: 200 }
  );
}
