import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import type { Prisma, Role } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const SESSION_COOKIE_NAME = "trustvault_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const BCRYPT_ROUNDS = 12;

// Valid 60-char bcrypt hash used to keep failed login timing uniform when an email is unknown.
const DUMMY_PASSWORD_HASH =
  "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/X4.G7y6P6n8K6v2W.";

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
  createdAt: Date;
}

export interface ActiveSession {
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
    createdAt: Date;
  };
  user: AuthenticatedUser;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export async function createSession(
  userId: string,
  tx?: Prisma.TransactionClient
) {
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const client = tx ?? prisma;

  const session = await client.session.create({
    data: {
      userId,
      tokenHash,
      expiresAt,
    },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  return { rawToken, session };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function parseAuthCredentials(
  request: Request
): Promise<
  | { ok: true; email: string; password: string }
  | { ok: false; error: string }
> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, error: "Invalid JSON request body" };
  }

  if (!body || typeof body !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const { email, password } = body as Record<string, unknown>;

  if (typeof email !== "string" || typeof password !== "string") {
    return { ok: false, error: "Email and password are required" };
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail) || normalizedEmail.length > 254) {
    return { ok: false, error: "Invalid email address" };
  }

  if (password.length === 0) {
    return { ok: false, error: "Password is required" };
  }

  return { ok: true, email: normalizedEmail, password };
}

export function extractRequestAuditMetadata(
  request: Request
): Prisma.InputJsonObject {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const realIp = request.headers.get("x-real-ip");
  const ip = forwardedFor?.split(",")[0]?.trim() || realIp?.trim() || null;
  const userAgent = request.headers.get("user-agent") || null;

  return {
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

export async function getSessionFromToken(
  rawToken: string | null | undefined
): Promise<ActiveSession | null> {
  if (!rawToken || typeof rawToken !== "string") {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const record = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          role: true,
          createdAt: true,
        },
      },
    },
  });

  if (!record) {
    return null;
  }

  if (record.expiresAt <= new Date()) {
    await prisma.session.deleteMany({ where: { id: record.id } });
    return null;
  }

  return {
    session: {
      id: record.id,
      userId: record.userId,
      expiresAt: record.expiresAt,
      createdAt: record.createdAt,
    },
    user: record.user,
  };
}

export async function getCurrentSession(): Promise<ActiveSession | null> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return getSessionFromToken(rawToken);
}

export async function authenticateRequest(
  request: NextRequest
): Promise<
  | { authenticated: true; session: ActiveSession }
  | { authenticated: false; response: NextResponse }
> {
  const rawToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const active = await getSessionFromToken(rawToken);

  if (!active) {
    const response = NextResponse.json(
      { error: "Unauthorized" },
      {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      }
    );
    if (rawToken) {
      clearSessionCookie(response);
    }
    return { authenticated: false, response };
  }

  return { authenticated: true, session: active };
}

export async function invalidateSessionByToken(
  rawToken: string | null | undefined
): Promise<void> {
  if (!rawToken || typeof rawToken !== "string") {
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  await prisma.session.deleteMany({ where: { tokenHash } });
}

export function setSessionCookie(
  response: NextResponse,
  rawToken: string,
  expiresAt: Date
): void {
  response.cookies.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    expires: new Date(0),
    maxAge: 0,
  });
}
