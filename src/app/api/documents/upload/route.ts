import crypto from "node:crypto";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { AuditAction } from "@/generated/prisma/client";
import { createAuditLog } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { deleteObject, putObject } from "@/lib/storage";

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/plain",
]);

function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || "document");
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, "").trim();
  return cleaned || "document";
}

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.authenticated) {
    return auth.response;
  }

  const { user } = auth.session;

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart/form-data request body" },
      { status: 400 }
    );
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof Blob)) {
    return NextResponse.json(
      { error: "File field is required" },
      { status: 400 }
    );
  }

  const mimeType = fileEntry.type.trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return NextResponse.json(
      {
        error:
          "Unsupported file type. Allowed types: application/pdf, image/png, image/jpeg, text/plain.",
      },
      { status: 400 }
    );
  }

  if (fileEntry.size === 0) {
    return NextResponse.json(
      { error: "Uploaded file must not be empty" },
      { status: 400 }
    );
  }

  if (fileEntry.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: "File exceeds the maximum allowed size of 10 MB" },
      { status: 413 }
    );
  }

  const buffer = Buffer.from(await fileEntry.arrayBuffer());
  if (buffer.byteLength === 0) {
    return NextResponse.json(
      { error: "Uploaded file must not be empty" },
      { status: 400 }
    );
  }
  if (buffer.byteLength > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: "File exceeds the maximum allowed size of 10 MB" },
      { status: 413 }
    );
  }

  const rawFilename =
    "name" in fileEntry && typeof fileEntry.name === "string"
      ? fileEntry.name
      : "document";
  const originalFilename = sanitizeFilename(rawFilename);

  const titleEntry = formData.get("title");
  const title =
    typeof titleEntry === "string" && titleEntry.trim().length > 0
      ? titleEntry.trim().slice(0, 200)
      : originalFilename;

  const storageKey = crypto.randomUUID();
  await putObject(storageKey, buffer, mimeType);

  try {
    const document = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: {
          ownerId: user.id,
          title,
          originalFilename,
          mimeType,
          sizeBytes: buffer.byteLength,
          storageKey,
        },
        select: {
          id: true,
          ownerId: true,
          title: true,
          originalFilename: true,
          mimeType: true,
          sizeBytes: true,
          createdAt: true,
        },
      });

      await createAuditLog({
        actorId: user.id,
        action: AuditAction.UPLOAD,
        documentId: created.id,
        metadata: {
          title: created.title,
          originalFilename: created.originalFilename,
          mimeType: created.mimeType,
          sizeBytes: created.sizeBytes,
        },
        tx,
      });

      return created;
    });

    return NextResponse.json({ document }, { status: 201 });
  } catch (error) {
    await deleteObject(storageKey).catch((cleanupError) => {
      console.error("Failed to clean up orphaned object:", cleanupError);
    });
    console.error("Document upload failed:", error);
    return NextResponse.json(
      { error: "Failed to save uploaded document" },
      { status: 500 }
    );
  }
}
