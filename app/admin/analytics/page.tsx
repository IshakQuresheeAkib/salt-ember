"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import type {
  AdminAnalyticsDto,
  AnalyticsRange,
  DishAnalyticsRow,
} from "@/shared/orders";

const RANGES: Array<{ key: AnalyticsRange; label: string }> = [
  { key: "7d", label: "Last 7 Days" },
  { key: "30d", label: "Last 30 Days" },
  { key: "all", label: "All Time" },
];

function formatBdt(amount: number): string {
  return `৳${amount.toLocaleString("en-IN")}`;
}

function DishLeaderboard({
  title,
  subtitle,
  rows,
}: {
  title: string;
  subtitle: string;
  rows: DishAnalyticsRow[];
}) {
  return (
    <section className="rounded-2xl border border-border/40 bg-surface p-5">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>

      {rows.length === 0 ? (
        <p className="mt-6 text-center text-xs text-muted-foreground">
          No dish sales recorded in this period yet.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border/30 text-muted-foreground">
                <th className="py-2 pr-2 font-medium">#</th>
                <th className="py-2 pr-3 font-medium">Dish</th>
                <th className="py-2 pr-3 text-right font-medium">Qty</th>
                <th className="py-2 pr-3 text-right font-medium">Orders</th>
                <th className="py-2 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/20">
              {rows.map((row, idx) => (
                <tr key={row.dishName}>
                  <td className="py-2.5 pr-2 font-mono text-muted-foreground">{idx + 1}</td>
                  <td className="py-2.5 pr-3 font-medium text-foreground">{row.dishName}</td>
                  <td className="py-2.5 pr-3 text-right font-mono font-semibold text-orange">
                    {row.quantity}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono text-muted-foreground">
                    {row.orderCount}
                  </td>
                  <td className="py-2.5 text-right font-mono text-foreground">
                    {formatBdt(row.revenueBdt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AdminAnalyticsView() {
  const router = useRouter();
  const [range, setRange] = useState<AnalyticsRange>("7d");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [data, setData] = useState<AdminAnalyticsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetch(`/api/admin/analytics?range=${range}`, {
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
          setError("Could not load analytics. Please try again.");
          return;
        }
        const json = (await res.json()) as AdminAnalyticsDto;
        if (!active || controller.signal.aborted) return;
        setError(null);
        setData(json);
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setError("Network error while loading analytics.");
        }
      })
      .finally(() => {
        if (active && !controller.signal.aborted) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [range, reloadNonce, router]);

  function handleSelectRange(nextRange: AnalyticsRange) {
    setRange(nextRange);
    setLoading(true);
    setError(null);
  }

  function handleRetry() {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }

  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-[var(--font-title)] text-3xl text-foreground">Analytics</h1>
          <p className="text-xs text-muted-foreground">
            Order volume, Cash-on-Delivery collections, and top-performing dishes
          </p>
        </div>

        <div
          className="inline-flex rounded-xl border border-border/40 bg-surface p-1"
          role="group"
          aria-label="Analytics range"
        >
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => handleSelectRange(r.key)}
              className={`cursor-pointer rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                range === r.key
                  ? "bg-primary text-primary-foreground"
                  : "text-foreground/80 hover:text-foreground"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl border border-orange/70 bg-orange/15 px-4 py-3 text-sm text-foreground"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={handleRetry}
            className="cursor-pointer rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground"
          >
            Retry
          </button>
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center text-sm text-muted-foreground">
          Loading analytics...
        </div>
      ) : s ? (
        <div className={loading ? "space-y-6 opacity-60 transition-opacity" : "space-y-6"}>
          {loading && (
            <p aria-live="polite" className="text-xs text-muted-foreground">
              Updating analytics...
            </p>
          )}
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-border/40 bg-surface p-5">
              <p className="text-xs font-medium text-muted-foreground">Total Orders</p>
              <p className="mt-2 font-mono text-3xl font-bold text-foreground">{s.totalOrders}</p>
              <p className="mt-2 text-xs text-muted-foreground">
                {s.deliveredOrders} delivered · {s.cancelledOrders} cancelled
              </p>
            </div>

            <div className="rounded-2xl border border-orange/60 bg-surface p-5">
              <p className="text-xs font-medium text-muted-foreground">Cash Collected (Paid)</p>
              <p className="mt-2 font-mono text-3xl font-bold text-orange">
                {formatBdt(s.collectedRevenueBdt)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Orders marked Payment Received
              </p>
            </div>

            <div className="rounded-2xl border border-border/40 bg-surface p-5">
              <p className="text-xs font-medium text-muted-foreground">Pending COD Revenue</p>
              <p className="mt-2 font-mono text-3xl font-bold text-foreground">
                {formatBdt(s.pendingCodRevenueBdt)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Active &amp; delivered orders awaiting cash
              </p>
            </div>

            <div className="rounded-2xl border border-border/40 bg-surface p-5">
              <p className="text-xs font-medium text-muted-foreground">Delivered Revenue</p>
              <p className="mt-2 font-mono text-3xl font-bold text-foreground">
                {formatBdt(s.deliveredRevenueBdt)}
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Avg non-cancelled order: {formatBdt(s.averageOrderValueBdt)}
              </p>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <DishLeaderboard
              title="Top Ordered Dishes"
              subtitle="All non-cancelled orders in selected period"
              rows={data.topOrderedDishes}
            />
            <DishLeaderboard
              title="Top Delivered Dishes"
              subtitle="Completed deliveries in selected period"
              rows={data.topDeliveredDishes}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function AdminAnalyticsPage() {
  return <AdminShell activeNav="analytics">{() => <AdminAnalyticsView />}</AdminShell>;
}
