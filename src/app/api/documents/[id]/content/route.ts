import { NextRequest, NextResponse } from "next/server";
import { AuditAction } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import { authorizeDocumentAccess } from "@/lib/authz";
import { getObject, StorageObjectNotFoundError } from "@/lib/storage";

const STRICT_NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
} as const;

function buildContentDisposition(
  disposition: "inline" | "attachment",
  filename: string
): string {
  const asciiFallback =
    filename
      .replace(/[\r\n"\\]/g, "_")
      .replace(/[^\x20-\x7e]/g, "_")
      .trim() || "document";
  const encodedFilename = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { id } = await context.params;
  const dispositionParam =
    request.nextUrl.searchParams.get("disposition") ?? "inline";

  if (dispositionParam !== "inline" && dispositionParam !== "attachment") {
    return NextResponse.json(
      { error: "Invalid disposition. Expected 'inline' or 'attachment'." },
      { status: 400, headers: STRICT_NO_CACHE_HEADERS }
    );
  }

  const requiredAction =
    dispositionParam === "attachment" ? "DOWNLOAD" : "VIEW";
  const authz = await authorizeDocumentAccess(
    auth.session.user.id,
    id,
    requiredAction
  );

  if (!authz.allowed) {
    return NextResponse.json(
      { error: authz.error },
      { status: authz.status, headers: STRICT_NO_CACHE_HEADERS }
    );
  }

  let fileBytes: Buffer;
  try {
    fileBytes = await getObject(authz.document.storageKey);
  } catch (error) {
    if (error instanceof StorageObjectNotFoundError) {
      return NextResponse.json(
        { error: "Document content not found" },
        { status: 404, headers: STRICT_NO_CACHE_HEADERS }
      );
    }
    console.error("Failed to read document content:", error);
    return NextResponse.json(
      { error: "Unable to read document content" },
      { status: 500, headers: STRICT_NO_CACHE_HEADERS }
    );
  }

  await createAuditLog({
    actorId: auth.session.user.id,
    action:
      dispositionParam === "attachment"
        ? AuditAction.DOWNLOAD
        : AuditAction.VIEW,
    documentId: authz.document.id,
    metadata: {
      disposition: dispositionParam,
      mimeType: authz.document.mimeType,
      sizeBytes: fileBytes.byteLength,
    },
  });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(fileBytes));
      controller.close();
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      "Content-Type": authz.document.mimeType,
      "Content-Length": String(fileBytes.byteLength),
      "Content-Disposition": buildContentDisposition(
        dispositionParam,
        authz.document.originalFilename
      ),
      "X-Content-Type-Options": "nosniff",
      ...STRICT_NO_CACHE_HEADERS,
    },
  });
}
