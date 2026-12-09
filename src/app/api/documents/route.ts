import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { user } = auth.session;

  const [ownedDocs, receivedShares] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        ownerId: true,
        title: true,
        originalFilename: true,
        mimeType: true,
        sizeBytes: true,
        createdAt: true,
        owner: {
          select: { email: true },
        },
        _count: {
          select: { shares: true },
        },
      },
    }),
    prisma.documentShare.findMany({
      where: { sharedWithUserId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        permission: true,
        createdAt: true,
        document: {
          select: {
            id: true,
            ownerId: true,
            title: true,
            originalFilename: true,
            mimeType: true,
            sizeBytes: true,
            createdAt: true,
            owner: {
              select: { email: true },
            },
          },
        },
      },
    }),
  ]);

  const owned = ownedDocs.map((doc) => ({
    id: doc.id,
    ownerId: doc.ownerId,
    ownerEmail: doc.owner.email,
    title: doc.title,
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    createdAt: doc.createdAt,
    shareCount: doc._count.shares,
  }));

  const sharedWithMe = receivedShares.map((share) => ({
    id: share.document.id,
    ownerId: share.document.ownerId,
    ownerEmail: share.document.owner.email,
    title: share.document.title,
    originalFilename: share.document.originalFilename,
    mimeType: share.document.mimeType,
    sizeBytes: share.document.sizeBytes,
    createdAt: share.document.createdAt,
    permission: share.permission,
    sharedAt: share.createdAt,
  }));

  return NextResponse.json(
    { owned, sharedWithMe },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
