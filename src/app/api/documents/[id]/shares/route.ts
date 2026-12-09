import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { authorizeDocumentAccess } from "@/lib/authz";
import { prisma } from "@/lib/prisma";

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
  const authz = await authorizeDocumentAccess(
    auth.session.user.id,
    id,
    "MANAGE"
  );
  if (!authz.allowed) {
    return NextResponse.json(
      { error: authz.error },
      { status: authz.status, headers: NO_STORE_HEADERS }
    );
  }

  const shares = await prisma.documentShare.findMany({
    where: { documentId: id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      sharedWithUserId: true,
      permission: true,
      grantedBy: true,
      createdAt: true,
      sharedWithUser: {
        select: {
          email: true,
        },
      },
    },
  });

  const formatted = shares.map((share) => ({
    id: share.id,
    userId: share.sharedWithUserId,
    email: share.sharedWithUser.email,
    permission: share.permission,
    grantedBy: share.grantedBy,
    createdAt: share.createdAt,
  }));

  return NextResponse.json(
    { shares: formatted },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
