"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const GUARANTEES = [
  {
    code: "G1",
    title: "Private Storage & Proxy Streaming",
    description:
      "Documents live exclusively in private object storage with zero public or signed URLs. Every byte streams through authenticated server handlers.",
  },
  {
    code: "G2",
    title: "Centralized Server-Side AuthZ",
    description:
      "A single authorization engine enforces VIEW, DOWNLOAD, and MANAGE permissions for owners, admins, and recipients without leaking document existence.",
  },
  {
    code: "G3",
    title: "Instant Share Revocation",
    description:
      "Revoking access immediately deletes the server-side share record and terminates subsequent view or download requests.",
  },
  {
    code: "G4",
    title: "Zero-Cache Delivery & Watermarking",
    description:
      "Strict no-store cache headers prevent stale browser or CDN copies, paired with a live viewer identity and timestamp watermark.",
  },
  {
    code: "G5",
    title: "Tamper-Evident Audit Trail",
    description:
      "Every login, upload, view, download, share, revocation, and deletion is chained with SHA-256 prevHash -> rowHash verification.",
  },
];

export default function HomePage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;

    fetch("/api/auth/me", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          router.replace("/dashboard");
        } else {
          setChecking(false);
        }
      })
      .catch(() => {
        if (active) {
          setChecking(false);
        }
      });

    return () => {
      active = false;
    };
  }, [router]);

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <p className="text-sm text-slate-500">Checking session...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold tracking-wider text-emerald-400">
              TV
            </span>
            <span className="text-base font-semibold tracking-tight text-slate-900">
              TrustVault
            </span>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/login"
              className="rounded-md px-3.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900"
            >
              Login
            </Link>
            <Link
              href="/signup"
              className="rounded-md bg-slate-900 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
            >
              Sign Up
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <section className="max-w-3xl">
          <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
            Confidential Document Exchange
          </span>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            Zero-trust document sharing with instant revocation and cryptographic auditability.
          </h1>
          <p className="mt-4 text-base leading-relaxed text-slate-600">
            TrustVault keeps private files off public URLs, enforces strict per-user authorization on every byte streamed, and records every security event in an append-only SHA-256 hash chain.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              href="/login"
              className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800"
            >
              Login to Vault
            </Link>
            <Link
              href="/signup"
              className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100"
            >
              Create Account
            </Link>
          </div>
        </section>

        <section className="mt-14">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
            Security Guarantees
          </h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {GUARANTEES.map((g) => (
              <div
                key={g.code}
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <span className="inline-block rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-400">
                  {g.code}
                </span>
                <h3 className="mt-3 text-base font-semibold text-slate-900">
                  {g.title}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                  {g.description}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
