"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Navbar } from "@/components/Navbar";
import { formatBytes, formatTimestamp } from "@/lib/types";
import { useCurrentUser } from "@/lib/useCurrentUser";

interface DocumentDetail {
  id: string;
  ownerId: string;
  ownerEmail: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

interface DocumentPermissions {
  canView: boolean;
  canDownload: boolean;
  canManage: boolean;
  accessReason: "OWNER" | "ADMIN" | "SHARED";
}

function DocumentViewerContent() {
  const params = useParams<{ id: string }>();
  const documentId = params.id;
  const router = useRouter();
  const { user, loading: authLoading } = useCurrentUser({
    redirectToLogin: true,
  });

  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [permissions, setPermissions] = useState<DocumentPermissions | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [viewerTimestamp] = useState(() => new Date().toISOString());

  useEffect(() => {
    if (!user || !documentId) return;

    let active = true;

    async function loadDocument() {
      setLoading(true);
      setAccessDenied(false);
      setError(null);
      try {
        const res = await fetch(`/api/documents/${documentId}`, {
          credentials: "same-origin",
          cache: "no-store",
        });

        if (!active) return;

        if (res.status === 401) {
          router.replace("/login");
          return;
        }

        if (res.status === 403 || res.status === 404) {
          setAccessDenied(true);
          return;
        }

        const data = (await res.json().catch(() => ({}))) as {
          document?: DocumentDetail;
          permissions?: DocumentPermissions;
          error?: string;
        };

        if (!res.ok || !data.document || !data.permissions) {
          setError(data.error || "Unable to load document.");
          return;
        }

        setDoc(data.document);
        setPermissions(data.permissions);
      } catch {
        if (active) {
          setError("Network error while loading document.");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    loadDocument();
    return () => {
      active = false;
    };
  }, [user, documentId, router]);

  useEffect(() => {
    if (!doc || doc.mimeType !== "text/plain") return;

    let active = true;

    fetch(`/api/documents/${doc.id}/content?disposition=inline`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 403 || res.status === 404) {
          setAccessDenied(true);
          return;
        }
        if (!res.ok) {
          setError("Failed to load text content.");
          return;
        }
        const text = await res.text();
        if (active) {
          setTextContent(text);
        }
      })
      .catch(() => {
        if (active) {
          setError("Network error while reading document content.");
        }
      });

    return () => {
      active = false;
    };
  }, [doc]);

  const textLoading =
    doc?.mimeType === "text/plain" &&
    textContent === null &&
    !error &&
    !accessDenied;

  const watermarkLabel = useMemo(() => {
    if (!user) return "";
    return `${user.email} · ${viewerTimestamp}`;
  }, [user, viewerTimestamp]);

  const watermarkCells = useMemo(() => Array.from({ length: 24 }), []);

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-500">Verifying session...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar user={user} />

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-8 sm:px-6">
        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center text-sm text-slate-500">
            Authorizing document access...
          </div>
        ) : accessDenied ? (
          <div className="mx-auto max-w-lg rounded-xl border border-rose-200 bg-white p-8 text-center shadow-xs">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-sm font-bold text-rose-700">
              403
            </div>
            <h1 className="mt-4 text-xl font-semibold text-slate-900">
              Access Denied or Revoked
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              You do not have permission to view this document, or your access was revoked by the owner.
            </p>
            <div className="mt-6">
              <Link
                href="/dashboard"
                className="inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                Back to My Documents
              </Link>
            </div>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-800"
          >
            {error}
          </div>
        ) : doc && permissions ? (
          <>
            {/* Document Header */}
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href="/dashboard"
                    className="text-xs font-medium text-slate-500 hover:text-slate-900"
                  >
                    ← My Documents
                  </Link>
                  <span className="text-slate-300">/</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      permissions.canDownload
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {permissions.canDownload ? "CAN DOWNLOAD" : "VIEW ONLY"}
                  </span>
                </div>
                <h1 className="mt-2 truncate text-xl font-bold text-slate-900">
                  {doc.title}
                </h1>
                <p className="mt-1 font-mono text-xs text-slate-500">
                  {doc.originalFilename} · {doc.mimeType} ·{" "}
                  {formatBytes(doc.sizeBytes)} · Uploaded{" "}
                  {formatTimestamp(doc.createdAt)} · Owner {doc.ownerEmail}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {permissions.canDownload && (
                  <a
                    href={`/api/documents/${doc.id}/content?disposition=attachment`}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
                  >
                    Download
                  </a>
                )}
              </div>
            </div>

            {/* Viewport with Repeating Diagonal Watermark */}
            <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
              {/* Non-intrusive repeating diagonal watermark overlay */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 grid select-none grid-cols-2 gap-12 overflow-hidden p-8 sm:grid-cols-3"
              >
                {watermarkCells.map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-center -rotate-24"
                  >
                    <span className="whitespace-nowrap font-mono text-xs font-semibold tracking-wider text-slate-900/15">
                      {watermarkLabel}
                    </span>
                  </div>
                ))}
              </div>

              <div className="relative z-10 min-h-[60vh]">
                {doc.mimeType === "application/pdf" ? (
                  <iframe
                    src={`/api/documents/${doc.id}/content?disposition=inline`}
                    title={doc.title}
                    className="h-[78vh] w-full border-0 bg-white"
                  />
                ) : doc.mimeType.startsWith("image/") ? (
                  <div className="flex min-h-[60vh] items-center justify-center bg-slate-100 p-6">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/api/documents/${doc.id}/content?disposition=inline`}
                      alt={doc.title}
                      onError={() => setAccessDenied(true)}
                      className="max-h-[75vh] w-auto rounded border border-slate-200 bg-white object-contain shadow-xs"
                    />
                  </div>
                ) : doc.mimeType === "text/plain" ? (
                  textLoading ? (
                    <div className="px-6 py-16 text-center text-sm text-slate-500">
                      Loading text content...
                    </div>
                  ) : (
                    <pre className="min-h-[60vh] whitespace-pre-wrap break-words bg-white p-6 font-mono text-sm leading-relaxed text-slate-800">
                      {textContent ?? ""}
                    </pre>
                  )
                ) : (
                  <div className="px-6 py-16 text-center text-sm text-slate-500">
                    Preview is not supported for {doc.mimeType}.
                  </div>
                )}
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}

export default function DocumentViewerPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50">
          <p className="text-sm text-slate-500">Loading document viewer...</p>
        </div>
      }
    >
      <DocumentViewerContent />
    </Suspense>
  );
}
