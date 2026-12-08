"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface AdminProfile {
  id: string;
  email: string;
  name: string;
  lastLoginAt: string | null;
}

const PASSWORD_ERRORS: Record<string, string> = {
  INVALID_CREDENTIALS: "Current password is incorrect.",
  WEAK_PASSWORD: "New password must be 10–128 characters.",
  PASSWORD_UNCHANGED: "New password must differ from current password.",
  RATE_LIMITED: "Too many password change attempts. Wait and try again.",
  CSRF_FORBIDDEN: "Request origin rejected. Reload and try again.",
};

export default function AdminHomePage() {
  const router = useRouter();
  const [admin, setAdmin] = useState<AdminProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwNotice, setPwNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingPw, setSavingPw] = useState(false);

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

  function handleRetrySession() {
    setLoadError(null);
    setLoading(true);
    setAttempt((n) => n + 1);
  }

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

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPwNotice(null);
    setSavingPw(true);
    try {
      const res = await fetch("/api/admin/auth/password", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
        message?: string;
      } | null;

      if (res.ok) {
        setCurrentPassword("");
        setNewPassword("");
        setPwNotice({ ok: true, text: "Password updated. Other sessions signed out." });
      } else if (res.status === 401 && data?.error === "UNAUTHORIZED") {
        router.replace("/admin/login");
      } else {
        const code = data?.error ?? "";
        setPwNotice({
          ok: false,
          text: PASSWORD_ERRORS[code] ?? data?.message ?? "Could not update password.",
        });
      }
    } catch {
      setPwNotice({ ok: false, text: "Network error while updating password." });
    } finally {
      setSavingPw(false);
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
          onClick={handleRetrySession}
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
    <main className="mx-auto max-w-2xl px-6 py-12">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border/40 pb-6">
        <div>
          <p className="text-xs font-medium tracking-[0.2em] text-orange uppercase">
            Salt &amp; Ember Admin
          </p>
          <h1 className="mt-1 font-[var(--font-title)] text-3xl text-foreground">
            Welcome, {admin.name}
          </h1>
          <p className="text-sm text-muted-foreground">{admin.email}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/orders"
            className="rounded-lg bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            Live Orders
          </Link>
          <Link
            href="/admin/analytics"
            className="rounded-lg border border-border/60 px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface"
          >
            Analytics
          </Link>
          <Link
            href="/admin/menu"
            className="rounded-lg border border-border/60 px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface"
          >
            Menu CMS
          </Link>
          <Link
            href="/admin/settings"
            className="rounded-lg border border-border/60 px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface"
          >
            Settings
          </Link>
          <button
            type="button"
            disabled={signingOut}
            onClick={handleLogout}
            className="cursor-pointer rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface disabled:opacity-60"
          >
            {signingOut ? "Signing out..." : "Sign Out"}
          </button>
        </div>
      </header>

      {logoutError && (
        <p
          role="alert"
          aria-live="polite"
          className="mt-4 rounded-lg border border-orange/70 bg-orange/15 px-3.5 py-2.5 text-sm text-foreground"
        >
          {logoutError}
        </p>
      )}

      <section className="mt-8 rounded-[20px] border border-border/40 bg-surface p-6">
        <h2 className="text-lg font-semibold text-foreground">Change Password</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Minimum 10 characters. Updating revokes all other active sessions.
        </p>

        <form onSubmit={handleChangePassword} className="mt-5 space-y-4">
          <div>
            <label htmlFor="current-password" className="block text-sm font-medium">
              Current Password
            </label>
            <input
              id="current-password"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-border/60 bg-background px-3.5 py-2.5 text-sm text-foreground"
            />
          </div>

          <div>
            <label htmlFor="new-password" className="block text-sm font-medium">
              New Password
            </label>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              maxLength={128}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-border/60 bg-background px-3.5 py-2.5 text-sm text-foreground"
            />
          </div>

          {pwNotice && (
            <p
              role={pwNotice.ok ? "status" : "alert"}
              aria-live="polite"
              className={`rounded-lg border px-3.5 py-2.5 text-sm text-foreground ${
                pwNotice.ok
                  ? "border-border/60 bg-background"
                  : "border-orange/70 bg-orange/15"
              }`}
            >
              {pwNotice.text}
            </p>
          )}

          <button
            type="submit"
            disabled={savingPw}
            className="cursor-pointer rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {savingPw ? "Updating..." : "Update Password"}
          </button>
        </form>
      </section>
    </main>
  );
}
