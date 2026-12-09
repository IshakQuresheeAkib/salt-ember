"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
  const navRef = useRef<HTMLElement | null>(null);

  // On phones the nav scrolls sideways; keep the current section in view.
  useEffect(() => {
    const nav = navRef.current;
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !current) return;
    const pad = 16;
    const left = current.offsetLeft - pad;
    const right = current.offsetLeft + current.offsetWidth + pad;
    if (left < nav.scrollLeft) {
      nav.scrollLeft = Math.max(0, left);
    } else if (right > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = right - nav.clientWidth;
    }
  }, [admin]);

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
      <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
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
          className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground max-lg:min-h-11"
        >
          Retry
        </button>
      </main>
    );
  }

  if (loading || !admin) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-2xl items-center justify-center px-6">
        <p className="text-sm text-muted-foreground">Verifying admin session...</p>
      </main>
    );
  }

  return (
    <div className="min-h-dvh bg-background text-foreground">
      {/* Phones: brand + sign out on top, nav scrolls sideways beneath. Tablet+: one row. */}
      <header className="sticky top-0 z-30 border-b border-border/40 bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 px-4 pt-1.5 sm:px-6 md:flex-nowrap md:gap-x-5 md:py-3">
          <Link
            href="/admin/orders"
            className="order-1 shrink-0 py-2 text-xs font-semibold tracking-[0.2em] text-orange uppercase md:py-0"
          >
            Salt &amp; Ember
          </Link>
          <div className="order-2 ml-auto flex items-center gap-3 md:order-3 md:ml-0">
            <span className="hidden max-w-40 truncate text-xs text-muted-foreground lg:inline">
              {admin.name}
            </span>
            <button
              type="button"
              disabled={signingOut}
              onClick={handleLogout}
              className="cursor-pointer rounded-lg border border-border/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface disabled:opacity-60 max-lg:min-h-11"
            >
              {signingOut ? "Signing out..." : "Sign Out"}
            </button>
          </div>
          <nav
            ref={navRef}
            aria-label="Admin navigation"
            className="admin-scroll-x order-3 -mx-4 flex w-[calc(100%+2rem)] items-center gap-1.5 px-4 pt-0.5 pb-2.5 sm:-mx-6 sm:w-[calc(100%+3rem)] sm:px-6 md:order-2 md:mx-0 md:w-auto md:flex-1 md:overflow-visible md:p-0"
          >
              {NAV_ITEMS.map((item) => {
                const isActive = item.key === activeNav;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors max-lg:min-h-11 ${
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

      <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6 sm:py-6">{children(admin)}</main>
    </div>
  );
}
