"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { CurrentUser } from "@/lib/types";

export function useCurrentUser(options?: { redirectToLogin?: boolean }) {
  const redirectToLogin = options?.redirectToLogin ?? true;
  const router = useRouter();
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const res = await fetch("/api/auth/me", {
          credentials: "same-origin",
          cache: "no-store",
        });

        if (!active) return;

        if (!res.ok) {
          setUser(null);
          if (redirectToLogin) {
            router.replace("/login");
          }
          return;
        }

        const data = (await res.json()) as { user: CurrentUser };
        setUser(data.user);
      } catch {
        if (active) {
          setUser(null);
          if (redirectToLogin) {
            router.replace("/login");
          }
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    checkSession();
    return () => {
      active = false;
    };
  }, [redirectToLogin, router]);

  return { user, loading };
}
