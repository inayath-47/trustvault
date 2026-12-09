import { NextResponse } from "next/server";
import { AuditAction, Prisma, Role } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import {
  createSession,
  extractRequestAuditMetadata,
  hashPassword,
  parseAuthCredentials,
  setSessionCookie,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;

export async function POST(request: Request) {
  const parsed = await parseAuthCredentials(request);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { email, password } = parsed;

  if (password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` },
      { status: 400 }
    );
  }

  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return NextResponse.json(
      { error: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes` },
      { status: 400 }
    );
  }

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (existingUser) {
    return NextResponse.json(
      { error: "An account with this email already exists" },
      { status: 409 }
    );
  }

  const passwordHash = await hashPassword(password);
  const auditMetadata = {
    ...extractRequestAuditMetadata(request),
    via: "signup",
  };

  try {
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          passwordHash,
          role: Role.USER,
        },
        select: {
          id: true,
          email: true,
          role: true,
          createdAt: true,
        },
      });

      const { rawToken, session } = await createSession(user.id, tx);

      await createAuditLog({
        actorId: user.id,
        action: AuditAction.LOGIN,
        documentId: null,
        metadata: auditMetadata,
        tx,
      });

      return { user, rawToken, session };
    });

    const response = NextResponse.json(
      { user: result.user },
      { status: 201 }
    );
    setSessionCookie(response, result.rawToken, result.session.expiresAt);
    return response;
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "An account with this email already exists" },
        { status: 409 }
      );
    }

    console.error("Signup error:", error);
    return NextResponse.json(
      { error: "Unable to create account" },
      { status: 500 }
    );
  }
}
