"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

export interface AdminProfile {
  id: string;
  email: string;
  name: string;
  lastLoginAt: string | null;
}

interface AdminShellProps {
  activeNav: "orders" | "analytics" | "menu" | "settings" | "account";
  pendingBadge?: number;
  children: (admin: AdminProfile) => ReactNode;
}

const NAV_ITEMS = [
  { key: "orders" as const, label: "Orders", href: "/admin/orders" },
  { key: "analytics" as const, label: "Analytics", href: "/admin/analytics" },
  { key: "menu" as const, label: "Menu CMS", href: "/admin/menu" },
  { key: "settings" as const, label: "Settings", href: "/admin/settings" },
  { key: "account" as const, label: "Account", href: "/admin" },
];

export function AdminShell({ activeNav, pendingBadge, children }: AdminShellProps) {
  const router = useRouter();
  const [admin, setAdmin] = useState<AdminProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/me", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (!res.ok) {
          setLoadError("Unable to verify your admin session. Please retry.");
          return;
        }
        const data = (await res.json()) as { admin: AdminProfile };
        setAdmin(data.admin);
      })
      .catch(() => {
        if (active) setLoadError("Network error while checking your admin session.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router, attempt]);

  async function handleLogout() {
    setLogoutError(null);
    setSigningOut(true);
    try {
      const res = await fetch("/api/admin/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (res.ok || res.status === 401) {
        router.replace("/admin/login");
        router.refresh();
        return;
      }
      setLogoutError("Sign out failed. Please try again before leaving this device.");
    } catch {
      setLogoutError("Network error while signing out. Please try again.");
    } finally {
      setSigningOut(false);
    }
  }

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <p role="alert" className="text-sm text-foreground">
          {loadError}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoadError(null);
            setLoading(true);
            setAttempt((n) => n + 1);
          }}
          className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        >
          Retry
        </button>
      </main>
    );
  }

  if (loading || !admin) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl items-center justify-center px-6">
        <p className="text-sm text-muted-foreground">Verifying admin session...</p>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border/40 bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-5">
            <Link
              href="/admin/orders"
              className="text-xs font-semibold tracking-[0.2em] text-orange uppercase"
            >
              Salt &amp; Ember
            </Link>
            <nav aria-label="Admin navigation" className="flex items-center gap-1.5">
              {NAV_ITEMS.map((item) => {
                const isActive = item.key === activeNav;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "text-foreground/80 hover:bg-surface hover:text-foreground"
                    }`}
                  >
                    {item.label}
                    {item.key === "orders" && typeof pendingBadge === "number" && pendingBadge > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none ${
                          isActive
                            ? "bg-background text-orange"
                            : "bg-orange text-primary-foreground"
                        }`}
                      >
                        {pendingBadge}
                      </span>
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden text-xs text-muted-foreground sm:inline">{admin.name}</span>
            <button
              type="button"
              disabled={signingOut}
              onClick={handleLogout}
              className="cursor-pointer rounded-lg border border-border/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface disabled:opacity-60"
            >
              {signingOut ? "Signing out..." : "Sign Out"}
            </button>
          </div>
        </div>
      </header>

      {logoutError && (
        <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
          <p
            role="alert"
            aria-live="polite"
            className="rounded-lg border border-orange/70 bg-orange/15 px-3.5 py-2.5 text-sm text-foreground"
          >
            {logoutError}
          </p>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children(admin)}</main>
    </div>
  );
}
