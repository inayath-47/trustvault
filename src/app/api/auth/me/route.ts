import { NextRequest, NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  getSessionFromToken,
} from "@/lib/auth";

export async function GET(request: NextRequest) {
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
    return response;
  }

  return NextResponse.json(
    { user: active.user },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
