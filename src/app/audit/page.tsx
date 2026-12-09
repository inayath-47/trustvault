"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Navbar } from "@/components/Navbar";
import {
  formatTimestamp,
  type AuditActionType,
  type AuditLogItem,
  type AuditVerification,
} from "@/lib/types";
import { useCurrentUser } from "@/lib/useCurrentUser";

const ACTION_FILTERS: Array<"ALL" | AuditActionType> = [
  "ALL",
  "LOGIN",
  "UPLOAD",
  "SHARE",
  "REVOKE",
  "VIEW",
  "DOWNLOAD",
  "DELETE",
];

const ACTION_BADGE_STYLES: Record<AuditActionType, string> = {
  LOGIN: "bg-slate-100 text-slate-800 ring-slate-200",
  UPLOAD: "bg-sky-100 text-sky-800 ring-sky-200",
  SHARE: "bg-indigo-100 text-indigo-800 ring-indigo-200",
  REVOKE: "bg-amber-100 text-amber-800 ring-amber-200",
  VIEW: "bg-emerald-100 text-emerald-800 ring-emerald-200",
  DOWNLOAD: "bg-teal-100 text-teal-800 ring-teal-200",
  DELETE: "bg-rose-100 text-rose-800 ring-rose-200",
};

function summarizeMetadata(metadata: Record<string, unknown>): string {
  const entries = Object.entries(metadata ?? {});
  if (entries.length === 0) return "—";
  return entries
    .map(([key, value]) => {
      const formatted =
        typeof value === "string" ? value : JSON.stringify(value);
      return `${key}: ${formatted}`;
    })
    .join(" · ");
}

function truncateHash(hash: string): string {
  if (hash.length <= 20) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
}

export default function AuditTrailPage() {
  const { user, loading: authLoading } = useCurrentUser({
    redirectToLogin: true,
  });

  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [verification, setVerification] = useState<AuditVerification | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<"ALL" | AuditActionType>(
    "ALL"
  );
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const loadAudit = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setVerifying(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const res = await fetch("/api/audit", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        logs?: AuditLogItem[];
        verification?: AuditVerification;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || "Failed to load audit trail.");
        return;
      }
      setLogs(data.logs ?? []);
      setVerification(data.verification ?? null);
    } catch {
      setError("Network error while verifying audit trail.");
    } finally {
      setLoading(false);
      setVerifying(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;

    fetch("/api/audit", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as {
          logs?: AuditLogItem[];
          verification?: AuditVerification;
          error?: string;
        };
        if (!active) return;
        if (!res.ok) {
          setError(data.error || "Failed to load audit trail.");
          return;
        }
        setLogs(data.logs ?? []);
        setVerification(data.verification ?? null);
      })
      .catch(() => {
        if (active) {
          setError("Network error while verifying audit trail.");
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
  }, [user]);

  const actionCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: logs.length };
    for (const action of ACTION_FILTERS) {
      if (action !== "ALL") counts[action] = 0;
    }
    for (const log of logs) {
      counts[log.action] = (counts[log.action] ?? 0) + 1;
    }
    return counts;
  }, [logs]);

  const filteredLogs = useMemo(() => {
    if (actionFilter === "ALL") return logs;
    return logs.filter((log) => log.action === actionFilter);
  }, [logs, actionFilter]);

  async function handleCopyHash(id: number, rowHash: string) {
    try {
      await navigator.clipboard.writeText(rowHash);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 1500);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  }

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

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Tamper-Evident Audit Trail
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {user.role === "ADMIN"
                ? "Global organization audit log with full SHA-256 hash-chain verification."
                : "Scoped to your logins and events on documents you own, verified against the global hash chain."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadAudit(true)}
            disabled={loading || verifying}
            className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            {verifying ? "Re-verifying..." : "Re-verify Chain"}
          </button>
        </div>

        {/* Cryptographic Integrity Banner */}
        {verification && (
          <div
            role="status"
            className={`rounded-xl border p-4 shadow-xs ${
              verification.valid
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-300 bg-rose-50 text-rose-900"
            }`}
          >
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <span
                  className={`inline-flex h-7 items-center rounded-full px-2.5 font-mono text-xs font-bold tracking-wider ${
                    verification.valid
                      ? "bg-emerald-600 text-white"
                      : "bg-rose-600 text-white"
                  }`}
                >
                  {verification.valid ? "VERIFIED" : "TAMPER ALERT"}
                </span>
                <p className="text-sm font-semibold">
                  {verification.valid
                    ? `CHAIN VERIFIED — ${verification.totalRecords} immutable ${
                        verification.totalRecords === 1 ? "record" : "records"
                      }`
                    : `CHAIN INTEGRITY BROKEN at record #${verification.brokenAtId ?? "unknown"}`}
                </p>
              </div>
              {verification.headHash && (
                <p className="font-mono text-xs opacity-80">
                  Head: {truncateHash(verification.headHash)}
                </p>
              )}
            </div>
            {!verification.valid && verification.reason && (
              <p className="mt-2 text-xs font-medium text-rose-800">
                Reason: {verification.reason}
              </p>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {error}
          </div>
        )}

        {/* Filter Bar + Table */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3">
            {ACTION_FILTERS.map((action) => {
              const active = actionFilter === action;
              return (
                <button
                  key={action}
                  type="button"
                  onClick={() => setActionFilter(action)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    active
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {action} ({actionCounts[action] ?? 0})
                </button>
              );
            })}
          </div>

          {loading ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              Verifying cryptographic chain...
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500">
              No audit events match this filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Seq</th>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Document</th>
                    <th className="px-4 py-3">Metadata</th>
                    <th className="px-4 py-3">SHA-256 Row Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-500">
                        #{log.id}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600">
                        {formatTimestamp(log.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-slate-900">
                        {log.actorEmail}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
                            ACTION_BADGE_STYLES[log.action]
                          }`}
                        >
                          {log.action}
                        </span>
                      </td>
                      <td className="max-w-[180px] truncate px-4 py-3 text-xs text-slate-700">
                        {log.documentTitle ? (
                          <span title={log.documentId ?? undefined}>
                            {log.documentTitle}
                          </span>
                        ) : log.documentId ? (
                          <span
                            className="font-mono text-slate-500"
                            title={log.documentId}
                          >
                            {log.documentId.slice(0, 10)}…
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td
                        className="max-w-[260px] truncate px-4 py-3 font-mono text-xs text-slate-500"
                        title={summarizeMetadata(log.metadata)}
                      >
                        {summarizeMetadata(log.metadata)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <div className="flex items-center gap-2">
                          <code
                            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700"
                            title={log.rowHash}
                          >
                            {truncateHash(log.rowHash)}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyHash(log.id, log.rowHash)}
                            className="rounded border border-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          >
                            {copiedId === log.id ? "Copied" : "Copy"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
