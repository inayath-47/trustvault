"use client";

import { useEffect, useState } from "react";
import {
  formatTimestamp,
  type DocumentShareItem,
  type OwnedDocumentItem,
  type SharePermissionType,
} from "@/lib/types";

interface ShareModalProps {
  document: OwnedDocumentItem | null;
  onClose: () => void;
  onSharesChanged: (documentId: string, shareCount: number) => void;
}

export function ShareModal({
  document,
  onClose,
  onSharesChanged,
}: ShareModalProps) {
  const [shares, setShares] = useState<DocumentShareItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [permission, setPermission] = useState<SharePermissionType>("VIEW");
  const [submitting, setSubmitting] = useState(false);
  const [revokingUserId, setRevokingUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!document) return;
    let active = true;

    fetch(`/api/documents/${document.id}/shares`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          shares?: DocumentShareItem[];
          error?: string;
        };
        if (!active) return;
        if (!res.ok) {
          setError(data.error || "Unable to load share list.");
          return;
        }
        setShares(data.shares ?? []);
      })
      .catch(() => {
        if (active) {
          setError("Network error while loading shares.");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [document]);

  if (!document) return null;

  async function handleGrantShare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!document) return;

    setError(null);
    setSuccess(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setError("Please enter a colleague's email address.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/documents/${document.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: trimmedEmail, permission }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        share?: DocumentShareItem;
        error?: string;
      };

      if (!res.ok || !data.share) {
        setError(data.error || "Unable to share document.");
        return;
      }

      const grantedShare = data.share;
      setShares((prev) => {
        const filtered = prev.filter((s) => s.userId !== grantedShare.userId);
        const updated = [grantedShare, ...filtered];
        onSharesChanged(document.id, updated.length);
        return updated;
      });
      setEmail("");
      setSuccess(`Granted ${permission} access to ${grantedShare.email}.`);
    } catch {
      setError("Network error while granting access.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(targetUserId: string) {
    if (!document) return;

    setError(null);
    setSuccess(null);
    setRevokingUserId(targetUserId);
    try {
      const res = await fetch(
        `/api/documents/${document.id}/share/${targetUserId}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        }
      );

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!res.ok) {
        setError(data.error || "Failed to revoke access.");
        return;
      }

      setShares((prev) => {
        const updated = prev.filter((s) => s.userId !== targetUserId);
        onSharesChanged(document.id, updated.length);
        return updated;
      });
      setSuccess("Access revoked immediately.");
    } catch {
      setError("Network error while revoking access.");
    } finally {
      setRevokingUserId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2
              id="share-modal-title"
              className="text-base font-semibold text-slate-900"
            >
              Manage Access
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {document.title} ({document.originalFilename})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            Close
          </button>
        </div>

        <div className="space-y-5 p-6">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {error}
            </div>
          )}
          {success && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {success}
            </div>
          )}

          <form onSubmit={handleGrantShare} className="space-y-3">
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Grant or Update Access
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="colleague@trustvault.local"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
              <select
                value={permission}
                onChange={(e) =>
                  setPermission(e.target.value as SharePermissionType)
                }
                aria-label="Share permission"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              >
                <option value="VIEW">VIEW</option>
                <option value="DOWNLOAD">DOWNLOAD</option>
              </select>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting ? "Sharing..." : "Share"}
              </button>
            </div>
          </form>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Active Recipients ({shares.length})
              </span>
            </div>

            {loading ? (
              <p className="py-4 text-center text-sm text-slate-500">
                Loading recipients...
              </p>
            ) : shares.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
                This document is private. No recipients have access yet.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                {shares.map((share) => (
                  <li
                    key={share.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {share.email}
                      </p>
                      <p className="text-xs text-slate-500">
                        Granted {formatTimestamp(share.createdAt)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          share.permission === "DOWNLOAD"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {share.permission}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRevoke(share.userId)}
                        disabled={revokingUserId === share.userId}
                        className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                      >
                        {revokingUserId === share.userId
                          ? "Revoking..."
                          : "Revoke"}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
