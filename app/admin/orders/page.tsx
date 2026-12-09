"use client";

import {
  AlertTriangle,
  Banknote,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Phone,
  RefreshCw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminShell } from "@/components/admin/admin-shell";
import { playOrderChime, unlockOrderAudio } from "@/components/admin/sound-alert";
import {
  ORDER_STATUS_LABELS,
  type AdminOrderDateFilter,
  type AdminOrderDto,
  type AdminOrdersListResponse,
  type AdminOrderStatusFilter,
  type OrderStatus,
} from "@/shared/orders";

const POLL_INTERVAL_MS = 15_000;
const BASE_TITLE = "Orders | Admin | Salt & Ember";

const STATUS_TABS: Array<{ key: AdminOrderStatusFilter; label: string }> = [
  { key: "active", label: "Active" },
  { key: "pending", label: "Pending" },
  { key: "accepted", label: "Preparing" },
  { key: "rider_on_the_way", label: "On the Way" },
  { key: "delivered", label: "Delivered" },
  { key: "cancelled", label: "Cancelled" },
  { key: "all", label: "All" },
];

const CANCEL_PRESETS = [
  "Customer requested cancellation",
  "Unreachable by phone",
  "Item out of stock",
  "Outside delivery range",
];

interface OrderToast {
  id: string;
  orderCode: string;
  customerName: string;
  totalBdt: number;
}

function formatDhakaTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Dhaka",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function isOrderUnalerted(order: AdminOrderDto): boolean {
  if (order.alertError !== null) return true;
  if (order.alertedAt !== null) return false;
  return Date.now() - new Date(order.createdAt).getTime() >= 15_000;
}

function nextActionFor(status: OrderStatus): { target: OrderStatus; label: string } | null {
  if (status === "pending") return { target: "accepted", label: "Accept Order" };
  if (status === "accepted") return { target: "rider_on_the_way", label: "Dispatch Rider" };
  if (status === "rider_on_the_way") return { target: "delivered", label: "Mark Delivered" };
  return null;
}

function statusBadgeClass(status: OrderStatus): string {
  switch (status) {
    case "pending":
      return "border-orange bg-orange/20 text-foreground";
    case "accepted":
      return "border-silver/50 bg-silver/10 text-foreground";
    case "rider_on_the_way":
      return "border-orange/60 bg-background text-orange";
    case "delivered":
      return "border-silver/40 bg-background text-silver";
    case "cancelled":
      return "border-border/30 bg-background/60 text-muted-foreground";
  }
}

async function requestAdminOrders(
  params: {
    status: AdminOrderStatusFilter;
    date: AdminOrderDateFilter;
    unalertedOnly: boolean;
    q: string;
    page: number;
  },
  signal?: AbortSignal,
): Promise<
  | { kind: "ok"; data: AdminOrdersListResponse }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string }
> {
  try {
    const qs = new URLSearchParams({
      status: params.status,
      date: params.date,
      page: String(params.page),
      limit: "20",
    });
    if (params.unalertedOnly) qs.set("unalerted", "true");
    if (params.q) qs.set("q", params.q);

    const res = await fetch(`/api/admin/orders?${qs.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (res.status === 401) return { kind: "unauthorized" };
    if (!res.ok) return { kind: "error", message: "Could not load orders. Will retry automatically." };
    return { kind: "ok", data: (await res.json()) as AdminOrdersListResponse };
  } catch {
    return { kind: "error", message: "Network error while fetching orders." };
  }
}

function AdminOrdersBoard({ onPendingCountChange }: { onPendingCountChange: (n: number) => void }) {
  const router = useRouter();
  const [statusFilter, setStatusFilter] = useState<AdminOrderStatusFilter>("active");
  const [dateFilter, setDateFilter] = useState<AdminOrderDateFilter>("all");
  const [unalertedOnly, setUnalertedOnly] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminOrdersListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const [soundEnabled, setSoundEnabled] = useState(false);
  const [toasts, setToasts] = useState<OrderToast[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [cancelTarget, setCancelTarget] = useState<AdminOrderDto | null>(null);
  const [cancelReason, setCancelReason] = useState(CANCEL_PRESETS[0]);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const seenPendingIdsRef = useRef<Set<string> | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const requestSeqRef = useRef(0);
  const lastPollAtRef = useRef(0);
  const cancelInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    if (!cancelTarget) return;
    cancelInputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCancelTarget(null);
        setCancelError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cancelTarget]);

  // Debounce search query slightly
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const applyOrdersPayload = useCallback(
    (payload: AdminOrdersListResponse) => {
      setError(null);
      setData(payload);
      onPendingCountChange(payload.counts.pending);
      if (page > payload.pagination.totalPages) {
        setPage(payload.pagination.totalPages);
      }
      setLastUpdated(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Dhaka",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(new Date()),
      );

      // Diff against unfiltered recentPending so alerts work regardless of active tab/search/page
      const pendingOrders = payload.recentPending ?? [];
      if (seenPendingIdsRef.current === null) {
        seenPendingIdsRef.current = new Set(pendingOrders.map((o) => o.id));
      } else {
        const fresh = pendingOrders.filter((o) => !seenPendingIdsRef.current!.has(o.id));
        for (const o of pendingOrders) {
          seenPendingIdsRef.current.add(o.id);
        }
        if (fresh.length > 0) {
          setToasts((prev) =>
            [
              ...fresh.map((o) => ({
                id: `${o.id}-${Date.now()}`,
                orderCode: o.orderCode,
                customerName: o.customerName,
                totalBdt: o.totalBdt,
              })),
              ...prev,
            ].slice(0, 5),
          );

          if (soundEnabledRef.current) {
            void playOrderChime();
          }
        }
      }
    },
    [onPendingCountChange, page],
  );

  const fetchOrders = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++requestSeqRef.current;
      lastPollAtRef.current = Date.now();
      const result = await requestAdminOrders(
        {
          status: statusFilter,
          date: dateFilter,
          unalertedOnly,
          q: searchQuery,
          page,
        },
        signal,
      );
      if (signal?.aborted || seq !== requestSeqRef.current) return;
      if (result.kind === "unauthorized") {
        router.replace("/admin/login");
      } else if (result.kind === "error") {
        setError(result.message);
      } else {
        applyOrdersPayload(result.data);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [statusFilter, dateFilter, unalertedOnly, searchQuery, page, router, applyOrdersPayload],
  );

  // Initial load + smart 15s polling that pauses when tab is hidden & refetches on focus/visibility
  useEffect(() => {
    const controller = new AbortController();
    const pollOnce = (force = false) => {
      const nowMs = Date.now();
      if (!force && nowMs - lastPollAtRef.current < 1500) {
        return;
      }
      lastPollAtRef.current = nowMs;
      const seq = ++requestSeqRef.current;
      void requestAdminOrders(
        {
          status: statusFilter,
          date: dateFilter,
          unalertedOnly,
          q: searchQuery,
          page,
        },
        controller.signal,
      ).then((result) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        if (result.kind === "unauthorized") {
          router.replace("/admin/login");
        } else if (result.kind === "error") {
          setError(result.message);
        } else {
          applyOrdersPayload(result.data);
        }
        setLoading(false);
        setRefreshing(false);
      });
    };

    pollOnce(true);

    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (timer) clearInterval(timer);
      if (!document.hidden) {
        timer = setInterval(() => {
          if (!document.hidden) {
            pollOnce(true);
          }
        }, POLL_INTERVAL_MS);
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      } else {
        pollOnce(false);
        startPolling();
      }
    };

    const handleFocus = () => {
      if (!document.hidden) {
        pollOnce(false);
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleFocus);

    return () => {
      controller.abort();
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleFocus);
    };
  }, [statusFilter, dateFilter, unalertedOnly, searchQuery, page, router, applyOrdersPayload]);

  // Flashing tab title while pending orders need attention
  const pendingCount = data?.counts.pending ?? 0;
  useEffect(() => {
    if (pendingCount <= 0) {
      document.title = BASE_TITLE;
      return;
    }

    let flash = true;
    document.title = `(${pendingCount}) New Order! — Salt & Ember`;
    const interval = setInterval(() => {
      flash = !flash;
      document.title = flash
        ? `(${pendingCount}) New Order! — Salt & Ember`
        : BASE_TITLE;
    }, 1200);

    return () => {
      clearInterval(interval);
      document.title = BASE_TITLE;
    };
  }, [pendingCount]);

  // Auto-dismiss toasts after 12 seconds
  useEffect(() => {
    if (toasts.length === 0) return;
    const t = setTimeout(() => {
      setToasts((prev) => prev.slice(0, -1));
    }, 12_000);
    return () => clearTimeout(t);
  }, [toasts]);

  async function handleToggleSound() {
    if (!soundEnabled) {
      await unlockOrderAudio();
      setSoundEnabled(true);
    } else {
      setSoundEnabled(false);
    }
  }

  async function handleStatusTransition(
    orderId: string,
    nextStatus: OrderStatus,
    reason?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/status`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          ...(reason ? { reason } : {}),
        }),
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return { ok: false, error: "Session expired" };
      }
      const body = (await res.json().catch(() => null)) as {
        order?: AdminOrderDto;
        message?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        const msg = body?.message ?? body?.error ?? "Could not update order status.";
        setActionError(msg);
        return { ok: false, error: msg };
      }
      await fetchOrders();
      return { ok: true };
    } catch {
      const msg = "Network error while updating order status.";
      setActionError(msg);
      return { ok: false, error: msg };
    } finally {
      setBusyOrderId(null);
    }
  }

  async function handleTogglePayment(order: AdminOrderDto) {
    setBusyOrderId(order.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/admin/orders/${order.id}/payment`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid: order.paidAt === null }),
      });
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        setActionError(body?.message ?? body?.error ?? "Could not update payment status.");
        return;
      }
      await fetchOrders();
    } catch {
      setActionError("Network error while updating payment status.");
    } finally {
      setBusyOrderId(null);
    }
  }

  function toggleExpanded(orderId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }

  return (
    <div className="space-y-5">
      {/* Toasts */}
      {toasts.length > 0 && (
        <div
          aria-live="assertive"
          className="fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2 sm:inset-x-auto sm:right-4 sm:w-80"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="flex items-start justify-between gap-3 rounded-xl border border-orange bg-background p-3.5 shadow-xl"
            >
              <div>
                <p className="text-xs font-bold tracking-wider text-orange uppercase">
                  New COD Order
                </p>
                <p className="mt-0.5 text-sm font-semibold text-foreground">
                  {toast.orderCode} · ৳{toast.totalBdt}
                </p>
                <p className="text-xs text-muted-foreground">{toast.customerName}</p>
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                className="-m-1 cursor-pointer rounded p-2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Header bar: Title + Sound toggle + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-[var(--font-title)] text-2xl text-foreground sm:text-3xl">Live Orders</h1>
          <p className="text-xs text-muted-foreground">
            Auto-refreshes every 15s while open
            {lastUpdated ? ` · Last sync ${lastUpdated} BST` : ""}
          </p>
        </div>

        <div className="grid w-full grid-cols-[1fr_auto] gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <button
            type="button"
            onClick={handleToggleSound}
            className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors max-lg:min-h-11 ${
              soundEnabled
                ? "border-orange bg-orange/15 text-foreground"
                : "border-border/60 bg-surface text-foreground hover:border-orange"
            }`}
          >
            {soundEnabled ? (
              <>
                <Bell className="h-4 w-4 text-orange" />
                Sound Alerts: ON
              </>
            ) : (
              <>
                <BellOff className="h-4 w-4 text-muted-foreground" />
                Sound Alerts: OFF<span className="max-sm:sr-only"> · Enable Sound</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              void fetchOrders();
            }}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border/50 bg-surface px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-orange disabled:opacity-60 max-lg:min-h-11"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Filters bar */}
      <div className="space-y-3 rounded-2xl border border-border/40 bg-surface p-3.5">
        <div
          className="admin-scroll-x -mx-3.5 flex items-center gap-1.5 px-3.5 md:mx-0 md:flex-wrap md:overflow-visible md:p-0"
          role="tablist"
          aria-label="Order status filter"
        >
          {STATUS_TABS.map((tab) => {
            const active = statusFilter === tab.key;
            const badge =
              tab.key === "pending"
                ? data?.counts.pending
                : tab.key === "active"
                  ? data?.counts.active
                  : undefined;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setStatusFilter(tab.key);
                  setPage(1);
                }}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors max-lg:min-h-11 ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-background/60 text-foreground/80 hover:bg-background"
                }`}
              >
                {tab.label}
                {typeof badge === "number" && badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                      active ? "bg-background text-orange" : "bg-orange/25 text-foreground"
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
          <div className="relative col-span-2 min-w-0 sm:min-w-[200px] sm:flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search code (SE-...), phone, or name"
              aria-label="Search orders"
              className="w-full rounded-lg border border-border/50 bg-background py-2 pr-3 pl-9 text-xs text-foreground placeholder:text-muted-foreground/70"
            />
          </div>

          <select
            aria-label="Date range"
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value as AdminOrderDateFilter);
              setPage(1);
            }}
            className="min-w-0 rounded-lg border border-border/50 bg-background px-3 py-2 text-xs text-foreground"
          >
            <option value="all">All Dates</option>
            <option value="today">Today (Sylhet)</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>

          <button
            type="button"
            onClick={() => {
              setUnalertedOnly((v) => !v);
              setPage(1);
            }}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors max-lg:min-h-11 ${
              unalertedOnly
                ? "border-orange bg-orange/20 text-foreground"
                : "border-border/50 bg-background text-foreground/80 hover:border-orange"
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5 text-orange" />
            Unalerted<span className="mobile:sr-only"> Telegram</span>
            {(data?.counts.unalerted ?? 0) > 0 && (
              <span className="rounded-full bg-orange px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground">
                {data?.counts.unalerted}
              </span>
            )}
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-orange/70 bg-orange/15 px-4 py-3 text-sm text-foreground"
        >
          {error}
        </p>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-orange bg-orange/15 px-4 py-3 text-sm text-foreground"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="cursor-pointer text-xs underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Orders list */}
      {loading && !data ? (
        <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center text-sm text-muted-foreground">
          Loading orders...
        </div>
      ) : !data || data.orders.length === 0 ? (
        <div className="rounded-2xl border border-border/30 bg-surface p-10 text-center">
          <p className="text-sm font-medium text-foreground">No orders match this view.</p>
          <p className="mt-1 text-xs text-muted-foreground">
            New Cash-on-Delivery orders will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {data.orders.map((order) => {
            const nextAction = nextActionFor(order.status);
            const canCancel =
              order.status === "pending" ||
              order.status === "accepted" ||
              order.status === "rider_on_the_way";
            const isBusy = busyOrderId === order.id;
            const isExpanded = expandedIds.has(order.id);
            const unalerted = isOrderUnalerted(order);

            return (
              <article
                key={order.id}
                className={`rounded-2xl border bg-surface p-4 transition-colors ${
                  order.status === "pending" ? "border-orange" : "border-border/40"
                }`}
              >
                {/* Card top row */}
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-base font-bold text-foreground">
                      {order.orderCode}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass(order.status)}`}
                    >
                      {ORDER_STATUS_LABELS[order.status]}
                    </span>
                    {order.paidAt ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-silver/50 bg-silver/15 px-2.5 py-0.5 text-[11px] font-semibold text-foreground">
                        <Check className="h-3 w-3 text-orange" />
                        COD Paid
                      </span>
                    ) : order.status !== "cancelled" ? (
                      <span className="rounded-full border border-border/40 bg-background px-2.5 py-0.5 text-[11px] text-muted-foreground">
                        COD Unpaid
                      </span>
                    ) : null}
                    {unalerted && (
                      <span
                        title={order.alertError ?? "Telegram alert not confirmed"}
                        className="inline-flex items-center gap-1 rounded-full border border-orange bg-orange/20 px-2.5 py-0.5 text-[11px] font-semibold text-foreground"
                      >
                        <AlertTriangle className="h-3 w-3 text-orange" />
                        Telegram Failed
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock className="h-3.5 w-3.5" />
                    {formatDhakaTime(order.createdAt)}
                  </div>
                </div>

                {/* Customer & Address */}
                <div className="mt-3 grid gap-3 border-y border-border/25 py-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1 text-xs break-words">
                    <p className="text-sm font-semibold text-foreground">{order.customerName}</p>
                    <a
                      href={`tel:${order.customerPhoneE164}`}
                      className="inline-flex items-center gap-1.5 font-medium text-orange hover:underline max-lg:min-h-11"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      {order.customerPhoneDisplay}
                    </a>
                    <p className="text-muted-foreground">
                      {order.isSylhetCityCorp
                        ? `Sylhet City Corp · Ward ${order.sccWardNumber}`
                        : "Outside Sylhet City Corp (confirm fee by phone)"}
                    </p>
                    <p className="text-foreground/90">{order.deliveryAddress}</p>
                    {order.deliveryNotes && (
                      <p className="text-muted-foreground">Note: {order.deliveryNotes}</p>
                    )}
                    {order.cancelReason && (
                      <p className="text-orange">Cancel reason: {order.cancelReason}</p>
                    )}
                  </div>

                  {/* Items & Totals */}
                  <div className="min-w-0 space-y-1.5 text-xs">
                    <ul className="space-y-1">
                      {order.items.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-baseline justify-between gap-2 text-foreground/90"
                        >
                          <span>
                            <strong className="text-orange">{item.quantity}×</strong>{" "}
                            {item.dishNameSnapshot}
                            {item.variantLabelSnapshot ? ` (${item.variantLabelSnapshot})` : ""}
                          </span>
                          <span className="shrink-0 font-mono">৳{item.lineTotalBdt}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="border-t border-border/25 pt-1.5">
                      <div className="flex justify-between text-muted-foreground">
                        <span>Subtotal</span>
                        <span className="font-mono">৳{order.subtotalBdt}</span>
                      </div>
                      <div className="flex justify-between text-muted-foreground">
                        <span>Delivery</span>
                        <span className="font-mono">
                          {order.deliveryFeePendingCall
                            ? "Confirm by phone"
                            : order.deliveryFeeBdt === 0
                              ? "Free"
                              : `৳${order.deliveryFeeBdt}`}
                        </span>
                      </div>
                      <div className="mt-1 flex justify-between text-sm font-bold text-foreground">
                        <span>Total COD</span>
                        <span className="font-mono text-orange">
                          ৳{order.totalBdt}
                          {order.deliveryFeePendingCall ? " + fee" : ""}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* One-tap Actions */}
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="grid grid-cols-[1fr_auto] gap-2 sm:flex sm:flex-wrap sm:items-center">
                    {nextAction && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleStatusTransition(order.id, nextAction.target)}
                        className="col-span-2 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60 max-lg:min-h-11"
                      >
                        {nextAction.target === "rider_on_the_way" && <Truck className="h-3.5 w-3.5" />}
                        {isBusy ? "Updating..." : nextAction.label}
                      </button>
                    )}

                    {order.status !== "cancelled" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTogglePayment(order)}
                        className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-60 max-lg:min-h-11 ${
                          order.paidAt
                            ? "border-silver/50 bg-background text-foreground hover:border-orange"
                            : "border-orange/70 bg-orange/15 text-foreground hover:bg-orange/25"
                        }`}
                      >
                        <Banknote className="h-3.5 w-3.5 text-orange" />
                        {order.paidAt ? "Paid ✓ (Mark Unpaid)" : "Payment Received"}
                      </button>
                    )}

                    {canCancel && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setCancelTarget(order);
                          setCancelReason(CANCEL_PRESETS[0]);
                          setCancelError(null);
                        }}
                        className="cursor-pointer rounded-lg border border-border/50 bg-background px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-orange hover:text-foreground disabled:opacity-60 max-lg:min-h-11"
                      >
                        Cancel
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleExpanded(order.id)}
                    className="inline-flex cursor-pointer items-center gap-1 self-center text-xs font-medium text-muted-foreground hover:text-foreground max-lg:min-h-11 sm:self-auto"
                  >
                    Audit Log ({order.events.length})
                    {isExpanded ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                {/* Expandable audit timeline */}
                {isExpanded && (
                  <div className="mt-3 rounded-xl border border-border/30 bg-background/80 p-3 text-xs break-words">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span>
                        Meta Purchase:{" "}
                        {order.purchaseSentAt
                          ? `Sent ${formatDhakaTime(order.purchaseSentAt)}`
                          : "Not sent"}
                      </span>
                      <span>
                        Telegram:{" "}
                        {order.alertedAt
                          ? `Sent ${formatDhakaTime(order.alertedAt)}`
                          : order.alertError
                            ? `Failed (${order.alertError})`
                            : "Pending"}
                      </span>
                    </div>
                    <ol className="space-y-1.5 border-t border-border/25 pt-2">
                      {order.events.map((ev) => (
                        <li key={ev.id} className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-foreground/90">
                            <span className="font-semibold uppercase text-orange">
                              {ev.actorType}
                            </span>{" "}
                            {ev.fromStatus && ev.fromStatus !== ev.toStatus
                              ? `${ev.fromStatus} → ${ev.toStatus}`
                              : ev.toStatus}
                            {ev.note ? ` · ${ev.note}` : ""}
                          </span>
                          <span className="text-[11px] text-muted-foreground">
                            {formatDhakaTime(ev.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {data && data.pagination.totalPages > 1 && (
        <div className="flex flex-col gap-2.5 rounded-xl border border-border/40 bg-surface px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between">
          <span className="text-muted-foreground">
            Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total}{" "}
            orders)
          </span>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="cursor-pointer rounded-lg border border-border/50 px-3 py-1.5 font-medium text-foreground disabled:opacity-40 max-lg:min-h-11"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={page >= data.pagination.totalPages}
              onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
              className="cursor-pointer rounded-lg border border-border/50 px-3 py-1.5 font-medium text-foreground disabled:opacity-40 max-lg:min-h-11"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Cancel Order Modal */}
      {cancelTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-modal-title"
          className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-background/80 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-dvh w-full max-w-md overflow-y-auto rounded-t-2xl border border-border/60 bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-2xl sm:p-6">
            <h2 id="cancel-modal-title" className="text-lg font-semibold text-foreground">
              Cancel Order {cancelTarget.orderCode}?
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Customer: {cancelTarget.customerName} ({cancelTarget.customerPhoneDisplay})
            </p>

            <div className="mt-4 flex flex-wrap gap-1.5">
              {CANCEL_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setCancelReason(preset)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] transition-colors max-lg:py-2.5 ${
                    cancelReason === preset
                      ? "border-orange bg-orange/20 text-foreground"
                      : "border-border/50 bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <label htmlFor="cancel-reason-input" className="mt-4 block text-xs font-medium">
              Reason
            </label>
            <input
              ref={cancelInputRef}
              id="cancel-reason-input"
              type="text"
              maxLength={200}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="mt-1 w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-sm text-foreground"
            />

            {cancelError && (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-orange bg-orange/15 px-3 py-2 text-xs text-foreground"
              >
                {cancelError}
              </p>
            )}

            <div className="mt-5 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setCancelTarget(null);
                  setCancelError(null);
                }}
                className="cursor-pointer rounded-lg border border-border/50 px-4 py-2 text-xs font-medium text-foreground max-lg:min-h-11"
              >
                Keep Order
              </button>
              <button
                type="button"
                disabled={busyOrderId === cancelTarget.id}
                onClick={async () => {
                  setCancelError(null);
                  const reasonText = cancelReason.trim() || "Cancelled by admin";
                  const outcome = await handleStatusTransition(
                    cancelTarget.id,
                    "cancelled",
                    reasonText,
                  );
                  if (outcome.ok) {
                    setCancelTarget(null);
                    setCancelError(null);
                  } else {
                    setCancelError(outcome.error ?? "Could not cancel order.");
                  }
                }}
                className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60 max-lg:min-h-11"
              >
                {busyOrderId === cancelTarget.id ? "Cancelling..." : "Confirm Cancel"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminOrdersPage() {
  const [pendingBadge, setPendingBadge] = useState(0);
  return (
    <AdminShell activeNav="orders" pendingBadge={pendingBadge}>
      {() => <AdminOrdersBoard onPendingCountChange={setPendingBadge} />}
    </AdminShell>
  );
}
