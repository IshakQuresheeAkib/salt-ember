"use client";

import { Check, Clock, Send, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import {
  DEFAULT_STORE_SETTINGS,
  WEEKDAY_KEYS,
  type AdminSettingsResponseDto,
  type StoreOpenState,
  type StoreSettingsDto,
  type StoreStatusMode,
  type WeekdayKey,
} from "@/shared/menu";

const DAY_LABELS: Record<WeekdayKey, string> = {
  sat: "Saturday",
  sun: "Sunday",
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
};

const STATUS_MODES: Array<{ value: StoreStatusMode; label: string; hint: string }> = [
  { value: "auto", label: "Auto (Follow Hours)", hint: "Opens and closes by Bangladesh time schedule below." },
  { value: "force_open", label: "Force Open", hint: "Accept orders immediately regardless of schedule." },
  { value: "force_closed", label: "Force Closed", hint: "Pause all new online orders with a custom message." },
];

function AdminSettingsView() {
  const router = useRouter();
  const [settings, setSettings] = useState<StoreSettingsDto>(DEFAULT_STORE_SETTINGS);
  const [storeState, setStoreState] = useState<StoreOpenState | null>(null);
  const [telegramConfigured, setTelegramConfigured] = useState(false);
  const [freeMinInput, setFreeMinInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingTg, setTestingTg] = useState(false);
  const [tgNotice, setTgNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetch("/api/admin/settings", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!active || controller.signal.aborted) return;
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (!res.ok) {
          setNotice({ ok: false, text: "Could not load store settings." });
          return;
        }
        const data = (await res.json()) as AdminSettingsResponseDto;
        if (!active || controller.signal.aborted) return;
        setSettings(data.settings);
        setStoreState(data.store);
        setTelegramConfigured(data.telegramConfigured);
        setFreeMinInput(
          data.settings.freeDeliveryMinBdt === null ? "" : String(data.settings.freeDeliveryMinBdt),
        );
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setNotice({ ok: false, text: "Network error while loading settings." });
        }
      })
      .finally(() => {
        if (active && !controller.signal.aborted) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [router]);

  function updateDay(
    day: WeekdayKey,
    patch: Partial<{ open: string; close: string; closed: boolean }>,
  ) {
    setSettings((prev) => ({
      ...prev,
      storeHours: {
        ...prev.storeHours,
        [day]: {
          ...prev.storeHours[day],
          ...patch,
        },
      },
    }));
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    setSaving(true);
    try {
      const parsedFreeMin = freeMinInput.trim() === "" ? null : Number(freeMinInput.trim());
      if (parsedFreeMin !== null && (!Number.isInteger(parsedFreeMin) || parsedFreeMin < 0)) {
        setNotice({ ok: false, text: "Free delivery minimum must be a whole number (0 or higher)." });
        return;
      }
      const payload: StoreSettingsDto = {
        ...settings,
        freeDeliveryMinBdt: parsedFreeMin,
      };
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as
        | (AdminSettingsResponseDto & { revalidated?: boolean; message?: string; error?: string })
        | null;
      if (!res.ok || !body?.settings) {
        setNotice({
          ok: false,
          text: body?.message ?? body?.error ?? "Could not save settings.",
        });
        return;
      }
      setSettings(body.settings);
      setStoreState(body.store);
      setTelegramConfigured(body.telegramConfigured);
      setFreeMinInput(
        body.settings.freeDeliveryMinBdt === null ? "" : String(body.settings.freeDeliveryMinBdt),
      );
      setNotice({
        ok: true,
        text: body.revalidated
          ? "Store settings saved and storefront refreshed."
          : "Store settings saved (storefront cache refreshes shortly).",
      });
    } catch {
      setNotice({ ok: false, text: "Network error while saving settings." });
    } finally {
      setSaving(false);
    }
  }

  async function handleTelegramTest() {
    setTgNotice(null);
    setTestingTg(true);
    try {
      const res = await fetch("/api/admin/settings/telegram-test", {
        method: "POST",
        credentials: "same-origin",
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (res.ok && body?.ok) {
        setTgNotice({ ok: true, text: body.message ?? "Test Telegram alert delivered." });
      } else {
        setTgNotice({
          ok: false,
          text: body?.message ?? body?.error ?? "Telegram test alert failed.",
        });
      }
    } catch {
      setTgNotice({ ok: false, text: "Network error while sending Telegram test alert." });
    } finally {
      setTestingTg(false);
    }
  }

  if (loading) {
    return (
      <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center text-sm text-muted-foreground">
        Loading store settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-[var(--font-title)] text-3xl text-foreground">Store Settings</h1>
          <p className="text-xs text-muted-foreground">
            Opening hours (Asia/Dhaka), manual open/closed override, delivery fees, and Telegram failover alerts
          </p>
        </div>

        {storeState && (
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
              storeState.isOpen
                ? "border-silver/50 bg-silver/15 text-foreground"
                : "border-orange bg-orange/20 text-foreground"
            }`}
          >
            <Clock className="h-3.5 w-3.5 text-orange" />
            {storeState.isOpen ? "Store Currently OPEN" : "Store Currently CLOSED"}
          </span>
        )}
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Store Status Mode */}
        <section className="rounded-2xl border border-border/40 bg-surface p-5 space-y-4">
          <h2 className="text-base font-semibold text-foreground">Ordering Availability</h2>
          <div className="grid gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="Store status mode">
            {STATUS_MODES.map((m) => {
              const selected = settings.storeStatusMode === m.value;
              return (
                <label
                  key={m.value}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                    selected
                      ? "border-orange bg-orange/15"
                      : "border-border/40 bg-background/60 hover:border-border"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="storeStatusMode"
                      value={m.value}
                      checked={selected}
                      onChange={() =>
                        setSettings((prev) => ({ ...prev, storeStatusMode: m.value }))
                      }
                      className="accent-orange"
                    />
                    <span className="text-sm font-semibold text-foreground">{m.label}</span>
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">{m.hint}</p>
                </label>
              );
            })}
          </div>

          <div>
            <label htmlFor="closed-message" className="block text-xs font-medium text-foreground">
              Force-Closed Message (shown to customers when Force Closed)
            </label>
            <input
              id="closed-message"
              type="text"
              maxLength={240}
              value={settings.closedMessage ?? ""}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  closedMessage: e.target.value || null,
                }))
              }
              placeholder="e.g., Closed for Eid holiday. Reopening Saturday at 11:00 AM."
              className="mt-1.5 w-full rounded-lg border border-border/50 bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70"
            />
          </div>
        </section>

        {/* Weekly Opening Hours */}
        <section className="rounded-2xl border border-border/40 bg-surface p-5 space-y-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">Weekly Hours (Bangladesh Time)</h2>
            <p className="text-xs text-muted-foreground">
              Closing time earlier than opening time (e.g. 14:00 to 01:00) spans past midnight automatically.
            </p>
          </div>
          <div className="divide-y divide-border/25">
            {WEEKDAY_KEYS.map((day) => {
              const win = settings.storeHours[day];
              const isClosed = Boolean(win.closed);
              return (
                <div
                  key={day}
                  className="flex flex-col gap-2 py-3 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
                >
                  <span className="font-medium text-foreground sm:w-28">{DAY_LABELS[day]}</span>
                  <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                    <label className="flex flex-col items-stretch gap-1 text-xs text-muted-foreground sm:inline-flex sm:flex-row sm:items-center sm:gap-1.5">
                      Open
                      <input
                        type="time"
                        aria-label={`${DAY_LABELS[day]} opening time`}
                        disabled={isClosed}
                        value={win.open}
                        onChange={(e) => updateDay(day, { open: e.target.value })}
                        className="w-full rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs text-foreground disabled:opacity-40 sm:w-auto"
                      />
                    </label>
                    <label className="flex flex-col items-stretch gap-1 text-xs text-muted-foreground sm:inline-flex sm:flex-row sm:items-center sm:gap-1.5">
                      Close
                      <input
                        type="time"
                        aria-label={`${DAY_LABELS[day]} closing time`}
                        disabled={isClosed}
                        value={win.close}
                        onChange={(e) => updateDay(day, { close: e.target.value })}
                        className="w-full rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs text-foreground disabled:opacity-40 sm:w-auto"
                      />
                    </label>
                    <label className="col-span-2 inline-flex cursor-pointer items-center gap-1.5 text-xs text-foreground sm:col-span-1">
                      <input
                        type="checkbox"
                        checked={isClosed}
                        onChange={(e) => updateDay(day, { closed: e.target.checked })}
                        className="accent-orange"
                      />
                      Closed
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Delivery & Order Fees */}
        <section className="rounded-2xl border border-border/40 bg-surface p-5 space-y-4">
          <h2 className="text-base font-semibold text-foreground">Delivery &amp; Minimum Order (BDT)</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="scc-fee" className="block text-xs font-medium text-foreground">
                Sylhet City Corp Flat Fee (৳)
              </label>
              <input
                id="scc-fee"
                type="number"
                min={0}
                step={1}
                required
                value={settings.sccDeliveryFeeBdt}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    sccDeliveryFeeBdt: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                  }))
                }
                className="mt-1.5 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>

            <div>
              <label htmlFor="free-delivery-min" className="block text-xs font-medium text-foreground">
                Free Delivery Above (৳, optional)
              </label>
              <input
                id="free-delivery-min"
                type="number"
                min={0}
                step={1}
                value={freeMinInput}
                onChange={(e) => setFreeMinInput(e.target.value)}
                placeholder="Disabled"
                className="mt-1.5 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground/70"
              />
            </div>

            <div>
              <label htmlFor="min-order" className="block text-xs font-medium text-foreground">
                Minimum Order Subtotal (৳)
              </label>
              <input
                id="min-order"
                type="number"
                min={0}
                step={1}
                required
                value={settings.minOrderBdt}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    minOrderBdt: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                  }))
                }
                className="mt-1.5 w-full rounded-lg border border-border/50 bg-background px-3 py-2 font-mono text-sm text-foreground"
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Outside Sylhet City Corporation addresses always display &ldquo;Delivery fee confirmed by phone&rdquo;.
          </p>
        </section>

        {notice && (
          <p
            role={notice.ok ? "status" : "alert"}
            aria-live="polite"
            className={`rounded-xl border px-4 py-3 text-sm text-foreground ${
              notice.ok
                ? "border-silver/50 bg-surface"
                : "border-orange bg-orange/15"
            }`}
          >
            {notice.text}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <Check className="h-4 w-4" />
            {saving ? "Saving..." : "Save Store Settings"}
          </button>
        </div>
      </form>

      {/* Telegram Failover Test */}
      <section className="rounded-2xl border border-border/40 bg-surface p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-foreground">Telegram Order Alerts</h2>
            <p className="text-xs text-muted-foreground">
              {telegramConfigured
                ? "Bot token and chat ID are configured on the server."
                : "Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in server environment to enable alerts."}
            </p>
          </div>
          <button
            type="button"
            disabled={testingTg}
            onClick={handleTelegramTest}
            className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-orange bg-orange/15 px-3.5 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-orange/25 disabled:opacity-60"
          >
            <Send className="h-3.5 w-3.5 text-orange" />
            {testingTg ? "Sending..." : "Send Test Telegram Alert"}
          </button>
        </div>

        {!telegramConfigured && (
          <p className="inline-flex items-center gap-1.5 text-xs text-orange">
            <ShieldAlert className="h-3.5 w-3.5" />
            Telegram credentials not detected on the API server.
          </p>
        )}

        {tgNotice && (
          <p
            role={tgNotice.ok ? "status" : "alert"}
            aria-live="polite"
            className={`rounded-lg border px-3.5 py-2.5 text-xs text-foreground ${
              tgNotice.ok
                ? "border-silver/50 bg-background"
                : "border-orange bg-orange/15"
            }`}
          >
            {tgNotice.text}
          </p>
        )}
      </section>
    </div>
  );
}

export default function AdminSettingsPage() {
  return <AdminShell activeNav="settings">{() => <AdminSettingsView />}</AdminShell>;
}
