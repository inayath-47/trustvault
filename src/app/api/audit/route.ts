import { NextRequest, NextResponse } from "next/server";
import { AuditAction, Prisma, Role } from "@/generated/prisma/client";
import { verifyAuditChain } from "@/lib/audit";
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  getSessionFromToken,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(request: NextRequest) {
  const rawToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const active = await getSessionFromToken(rawToken);

  if (!active) {
    const response = NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
    if (rawToken) {
      clearSessionCookie(response);
    }
    return response;
  }

  const { user } = active;

  let whereClause: Prisma.AuditLogWhereInput = {};
  const docTitleMap = new Map<string, string>();

  if (user.role !== Role.ADMIN) {
    const ownedDocs = await prisma.document.findMany({
      where: { ownerId: user.id },
      select: { id: true, title: true },
    });

    for (const doc of ownedDocs) {
      docTitleMap.set(doc.id, doc.title);
    }

    const ownedDocIds = ownedDocs.map((d) => d.id);
    whereClause = {
      OR: [
        { actorId: user.id, action: AuditAction.LOGIN },
        ...(ownedDocIds.length > 0
          ? [{ documentId: { in: ownedDocIds } }]
          : []),
      ],
    };
  }

  const [logs, verification] = await Promise.all([
    prisma.auditLog.findMany({
      where: whereClause,
      orderBy: { id: "desc" },
      select: {
        id: true,
        actorId: true,
        action: true,
        documentId: true,
        metadata: true,
        prevHash: true,
        rowHash: true,
        createdAt: true,
        actor: {
          select: {
            email: true,
          },
        },
      },
    }),
    verifyAuditChain(),
  ]);

  if (user.role === Role.ADMIN) {
    const docIds = Array.from(
      new Set(
        logs
          .map((log) => log.documentId)
          .filter((id): id is string => id !== null)
      )
    );

    if (docIds.length > 0) {
      const docs = await prisma.document.findMany({
        where: { id: { in: docIds } },
        select: { id: true, title: true },
      });
      for (const doc of docs) {
        docTitleMap.set(doc.id, doc.title);
      }
    }
  }

  const formattedLogs = logs.map((log) => ({
    id: log.id,
    actorId: log.actorId,
    actorEmail: log.actor.email,
    action: log.action,
    documentId: log.documentId,
    documentTitle: log.documentId
      ? (docTitleMap.get(log.documentId) ?? null)
      : null,
    metadata: log.metadata,
    prevHash: log.prevHash,
    rowHash: log.rowHash,
    createdAt: log.createdAt,
  }));

  return NextResponse.json(
    {
      logs: formattedLogs,
      verification,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
