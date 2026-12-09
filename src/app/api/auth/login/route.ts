import { NextResponse } from "next/server";
import { AuditAction } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import {
  createSession,
  extractRequestAuditMetadata,
  parseAuthCredentials,
  setSessionCookie,
  verifyDummyPassword,
  verifyPassword,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const parsed = await parseAuthCredentials(request);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { email, password } = parsed;

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      passwordHash: true,
      role: true,
      createdAt: true,
    },
  });

  if (!user) {
    await verifyDummyPassword(password);
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 }
    );
  }

  const passwordValid = await verifyPassword(password, user.passwordHash);
  if (!passwordValid) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 }
    );
  }

  const auditMetadata = extractRequestAuditMetadata(request);

  const { rawToken, session } = await prisma.$transaction(async (tx) => {
    const created = await createSession(user.id, tx);

    await createAuditLog({
      actorId: user.id,
      action: AuditAction.LOGIN,
      documentId: null,
      metadata: auditMetadata,
      tx,
    });

    return created;
  });

  const response = NextResponse.json(
    {
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
      },
    },
    { status: 200 }
  );
  setSessionCookie(response, rawToken, session.expiresAt);
  return response;
}
