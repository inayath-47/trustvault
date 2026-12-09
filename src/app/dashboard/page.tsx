"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navbar } from "@/components/Navbar";
import { ShareModal } from "@/components/ShareModal";
import {
  formatBytes,
  formatTimestamp,
  type OwnedDocumentItem,
  type SharedDocumentItem,
} from "@/lib/types";
import { useCurrentUser } from "@/lib/useCurrentUser";

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "text/plain",
]);

export default function DashboardPage() {
  const { user, loading: authLoading } = useCurrentUser({
    redirectToLogin: true,
  });

  const [activeTab, setActiveTab] = useState<"owned" | "shared">("owned");
  const [owned, setOwned] = useState<OwnedDocumentItem[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedDocumentItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState<string | null>(null);

  // Upload state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);

  // Share modal & deletion state
  const [sharingDoc, setSharingDoc] = useState<OwnedDocumentItem | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadDocuments = useCallback(async () => {
    setDocsLoading(true);
    setDocsError(null);
    try {
      const res = await fetch("/api/documents", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        owned?: OwnedDocumentItem[];
        sharedWithMe?: SharedDocumentItem[];
        error?: string;
      };
      if (!res.ok) {
        setDocsError(data.error || "Failed to load documents.");
        return;
      }
      setOwned(data.owned ?? []);
      setSharedWithMe(data.sharedWithMe ?? []);
    } catch {
      setDocsError("Network error while loading documents.");
    } finally {
      setDocsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;

    fetch("/api/documents", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          owned?: OwnedDocumentItem[];
          sharedWithMe?: SharedDocumentItem[];
          error?: string;
        };
        if (!active) return;
        if (!res.ok) {
          setDocsError(data.error || "Failed to load documents.");
          return;
        }
        setOwned(data.owned ?? []);
        setSharedWithMe(data.sharedWithMe ?? []);
      })
      .catch(() => {
        if (active) {
          setDocsError("Network error while loading documents.");
        }
      })
      .finally(() => {
        if (active) {
          setDocsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [user]);

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    setUploadError(null);
    setUploadSuccess(null);
    const file = event.target.files?.[0] ?? null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setUploadError(
        "Unsupported file type. Allowed: PDF, PNG, JPEG, or plain text (TXT)."
      );
      setSelectedFile(null);
      return;
    }
    if (file.size === 0) {
      setUploadError("File must not be empty.");
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      setUploadError("File exceeds the 10 MB maximum upload limit.");
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  function handleUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setUploadError(null);
    setUploadSuccess(null);

    if (!selectedFile) {
      setUploadError("Please choose a file to upload.");
      return;
    }

    const formData = new FormData();
    formData.append("file", selectedFile);
    if (title.trim()) {
      formData.append("title", title.trim());
    }

    setUploading(true);
    setUploadProgress(0);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents/upload");
    xhr.withCredentials = true;

    xhr.upload.addEventListener("progress", (progressEvent) => {
      if (progressEvent.lengthComputable) {
        setUploadProgress(
          Math.round((progressEvent.loaded / progressEvent.total) * 100)
        );
      }
    });

    xhr.addEventListener("load", () => {
      setUploading(false);
      setUploadProgress(null);

      let payload: { error?: string; document?: { title: string } } = {};
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        payload = {};
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        setUploadError(payload.error || "Upload failed.");
        return;
      }

      setSelectedFile(null);
      setTitle("");
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setUploadSuccess(
        `Uploaded "${payload.document?.title ?? "document"}" to private vault.`
      );
      setActiveTab("owned");
      loadDocuments();
    });

    xhr.addEventListener("error", () => {
      setUploading(false);
      setUploadProgress(null);
      setUploadError("Network error while uploading document.");
    });

    xhr.send(formData);
  }

  async function handleDeleteDocument(documentId: string) {
    setDeletingId(documentId);
    setDocsError(null);
    try {
      const res = await fetch(`/api/documents/${documentId}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setDocsError(data.error || "Failed to delete document.");
        return;
      }
      setConfirmDeleteId(null);
      setOwned((prev) => prev.filter((doc) => doc.id !== documentId));
    } catch {
      setDocsError("Network error while deleting document.");
    } finally {
      setDeletingId(null);
    }
  }

  function handleSharesChanged(documentId: string, shareCount: number) {
    setOwned((prev) =>
      prev.map((doc) =>
        doc.id === documentId ? { ...doc, shareCount } : doc
      )
    );
  }

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-500">Loading workspace...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar user={user} />

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              My Documents
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Private encrypted-at-rest vault storage with server-enforced sharing and instant revocation.
            </p>
          </div>
        </div>

        {/* Upload Panel */}
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Upload Confidential Document
            </h2>
            <span className="text-xs text-slate-500">
              PDF, PNG, JPG, TXT · Max 10 MB
            </span>
          </div>

          {uploadError && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {uploadError}
            </div>
          )}
          {uploadSuccess && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {uploadSuccess}
            </div>
          )}

          <form
            onSubmit={handleUpload}
            className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          >
            <div>
              <label
                htmlFor="doc-file"
                className="block text-xs font-medium text-slate-600"
              >
                File
              </label>
              <input
                ref={fileInputRef}
                id="doc-file"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/png,image/jpeg,text/plain"
                onChange={handleFileChange}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-xs file:font-semibold file:text-slate-800 hover:file:bg-slate-200"
              />
            </div>

            <div>
              <label
                htmlFor="doc-title"
                className="block text-xs font-medium text-slate-600"
              >
                Title (optional)
              </label>
              <input
                id="doc-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                placeholder="Defaults to filename"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={uploading || !selectedFile}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {uploading ? "Uploading..." : "Upload Document"}
            </button>
          </form>

          {uploadProgress !== null && (
            <div className="mt-3">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-emerald-600 transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Uploading: {uploadProgress}%
              </p>
            </div>
          )}
        </section>

        {docsError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {docsError}
          </div>
        )}

        {/* Tabs */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex border-b border-slate-200 px-4 pt-2">
            <button
              type="button"
              onClick={() => setActiveTab("owned")}
              className={`border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
                activeTab === "owned"
                  ? "border-slate-900 text-slate-900"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              Owned by Me
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                {owned.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("shared")}
              className={`border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
                activeTab === "shared"
                  ? "border-slate-900 text-slate-900"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              Shared With Me
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                {sharedWithMe.length}
              </span>
            </button>
          </div>

          {docsLoading ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              Loading documents...
            </div>
          ) : activeTab === "owned" ? (
            owned.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-slate-500">
                You have not uploaded any documents yet.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200">
                {owned.map((doc) => (
                  <li
                    key={doc.id}
                    className="flex flex-col justify-between gap-4 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-slate-900">
                          {doc.title}
                        </h3>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                          {doc.shareCount}{" "}
                          {doc.shareCount === 1 ? "share" : "shares"}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-xs text-slate-500">
                        {doc.originalFilename} · {formatBytes(doc.sizeBytes)} ·{" "}
                        {formatTimestamp(doc.createdAt)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/documents/${doc.id}`}
                        className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        View
                      </Link>
                      <a
                        href={`/api/documents/${doc.id}/content?disposition=attachment`}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Download
                      </a>
                      <button
                        type="button"
                        onClick={() => setSharingDoc(doc)}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Share / Manage Access
                      </button>

                      {confirmDeleteId === doc.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDeleteDocument(doc.id)}
                            disabled={deletingId === doc.id}
                            className="rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            {deletingId === doc.id ? "Deleting..." : "Confirm"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(doc.id)}
                          className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : sharedWithMe.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              No documents have been shared with you.
            </div>
          ) : (
            <ul className="divide-y divide-slate-200">
              {sharedWithMe.map((doc) => (
                <li
                  key={doc.id}
                  className="flex flex-col justify-between gap-4 px-5 py-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-sm font-semibold text-slate-900">
                        {doc.title}
                      </h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          doc.permission === "DOWNLOAD"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {doc.permission === "DOWNLOAD"
                          ? "CAN DOWNLOAD"
                          : "VIEW ONLY"}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-slate-500">
                      {doc.originalFilename} · {formatBytes(doc.sizeBytes)} ·
                      Shared by {doc.ownerEmail} ·{" "}
                      {formatTimestamp(doc.sharedAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Link
                      href={`/documents/${doc.id}`}
                      className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      View
                    </Link>
                    {doc.permission === "DOWNLOAD" && (
                      <a
                        href={`/api/documents/${doc.id}/content?disposition=attachment`}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Download
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {sharingDoc && (
        <ShareModal
          key={sharingDoc.id}
          document={sharingDoc}
          onClose={() => setSharingDoc(null)}
          onSharesChanged={handleSharesChanged}
        />
      )}
    </div>
  );
}
