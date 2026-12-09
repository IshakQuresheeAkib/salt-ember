"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock, RefreshCw, XCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { readSavedOrdersFromStorage } from "@/components/ordering/cart-provider";
import {
  ORDER_STATUS_LABELS,
  type OrderStatus,
  type PublicOrderDto,
} from "@/shared/orders";

const PROGRESS_STEPS: readonly OrderStatus[] = [
  "pending",
  "accepted",
  "rider_on_the_way",
  "delivered",
];

export default function OrderTrackerPage() {
  const params = useParams<{ code: string }>();
  const orderCode = String(params?.code ?? "").trim().toUpperCase();

  const [phone, setPhone] = useState("");
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [order, setOrder] = useState<PublicOrderDto | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  async function fetchOrder(targetPhone: string) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderCode)}?phone=${encodeURIComponent(targetPhone)}`,
        { cache: "no-store" },
      );
      if (res.status === 404) {
        setOrder(null);
        setError("Order not found. Please check the phone number used at checkout.");
        return;
      }
      if (res.status === 429) {
        setError("Too many status checks. Please wait a minute and tap Refresh.");
        return;
      }
      if (!res.ok) {
        setError("Temporarily unable to refresh status. Please try again.");
        return;
      }
      const data = (await res.json()) as { order: PublicOrderDto };
      setOrder(data.order);
      setVerifiedPhone(targetPhone);
    } catch {
      setError("Network error while loading your order status.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!orderCode) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInitializing(false);
      return;
    }
    const saved = readSavedOrdersFromStorage().find(
      (o) => o.orderCode.toUpperCase() === orderCode,
    );
    if (!saved) {
      setInitializing(false);
      return;
    }

    let active = true;
    fetch(
      `/api/orders/${encodeURIComponent(orderCode)}?phone=${encodeURIComponent(saved.phone)}`,
      { cache: "no-store" },
    )
      .then(async (res) => {
        if (!active) return;
        setPhone(saved.phone);
        if (res.ok) {
          const data = (await res.json()) as { order: PublicOrderDto };
          setOrder(data.order);
          setVerifiedPhone(saved.phone);
        } else if (res.status === 429) {
          setError("Too many status checks. Please wait a minute and try again.");
        }
      })
      .catch(() => {
        if (active) setError("Network error while loading your order status.");
      })
      .finally(() => {
        if (active) setInitializing(false);
      });

    return () => {
      active = false;
    };
  }, [orderCode]);

  async function handleVerifyPhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await fetchOrder(phone.trim());
  }

  async function handleCancelOrder() {
    if (!verifiedPhone || !order) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.orderCode)}/cancel`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: verifiedPhone,
          reason: cancelReason.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        order?: PublicOrderDto;
        message?: string;
        error?: string;
      } | null;

      if (res.ok && data?.order) {
        setOrder(data.order);
        setShowCancelConfirm(false);
        return;
      }
      setError(data?.message ?? data?.error ?? "Could not cancel order.");
    } catch {
      setError("Network error while cancelling order.");
    } finally {
      setCancelling(false);
    }
  }

  const currentStepIdx = order ? PROGRESS_STEPS.indexOf(order.status) : -1;

  return (
    <main className="mx-auto max-w-xl px-5 py-10">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-orange"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to Salt &amp; Ember Menu
      </Link>

      <div className="mt-6 rounded-3xl border border-orange/30 bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-[11px] tracking-[0.2em] text-orange uppercase">
              Order Status
            </p>
            <h1 className="mt-1 font-mono text-2xl font-bold text-silver">
              {orderCode || "Unknown Order"}
            </h1>
          </div>
          {verifiedPhone && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchOrder(verifiedPhone)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-medium text-silver hover:border-orange hover:text-orange disabled:opacity-60"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          )}
        </div>

        {initializing ? (
          <p className="mt-6 text-sm text-muted-foreground">Loading order status...</p>
        ) : !order ? (
          <form onSubmit={handleVerifyPhone} className="mt-6 space-y-4">
            <p className="text-sm text-muted-foreground">
              Enter the mobile number used when placing this order to view live status.
            </p>
            <div>
              <label htmlFor="track-phone" className="block text-xs font-medium text-silver">
                Mobile Number
              </label>
              <input
                id="track-phone"
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3.5 py-2.5 text-base sm:text-sm text-silver"
              />
            </div>
            {error && (
              <p role="alert" className="text-xs text-orange">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="min-h-11 w-full cursor-pointer rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60"
            >
              {loading ? "Checking..." : "View Order Status"}
            </button>
          </form>
        ) : (
          <div className="mt-6 space-y-6">
            {order.status === "cancelled" ? (
              <div className="flex items-start gap-3 rounded-2xl border border-orange/50 bg-orange/15 p-4">
                <XCircle className="mt-0.5 size-5 shrink-0 text-orange" aria-hidden="true" />
                <div>
                  <p className="text-sm font-bold text-silver">Order Cancelled</p>
                  {order.cancelReason && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Reason: {order.cancelReason}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <ol className="space-y-3" aria-label="Order progress">
                {PROGRESS_STEPS.map((statusStep, idx) => {
                  const completed = idx <= currentStepIdx;
                  return (
                    <li
                      key={statusStep}
                      className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm ${
                        completed
                          ? "border-orange/50 bg-orange/10 text-silver"
                          : "border-white/10 bg-background/40 text-muted-foreground"
                      }`}
                    >
                      {completed ? (
                        <CheckCircle2 className="size-4 shrink-0 text-orange" aria-hidden="true" />
                      ) : (
                        <Clock className="size-4 shrink-0 opacity-50" aria-hidden="true" />
                      )}
                      <span className="font-medium">{ORDER_STATUS_LABELS[statusStep]}</span>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="space-y-1.5 rounded-2xl border border-white/10 bg-background/60 p-4 text-xs">
              <p className="font-semibold text-silver">{order.customerName}</p>
              <p className="text-muted-foreground">{order.customerPhoneDisplay}</p>
              <p className="text-muted-foreground">
                {order.isSylhetCityCorp
                  ? `Sylhet City Corp — Ward ${order.sccWardNumber}`
                  : "Outside Sylhet City Corp"}
              </p>
              <p className="text-silver">{order.deliveryAddress}</p>
              {order.deliveryNotes && (
                <p className="text-muted-foreground">Notes: {order.deliveryNotes}</p>
              )}
            </div>

            <div className="rounded-2xl border border-white/10 bg-background/60 p-4">
              <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Order Summary
              </h2>
              <ul className="mt-3 space-y-2 text-sm">
                {order.items.map((item) => (
                  <li key={item.id} className="flex justify-between gap-2">
                    <span className="text-silver">
                      {item.quantity}× {item.dishNameSnapshot}
                      {item.variantLabelSnapshot ? ` (${item.variantLabelSnapshot})` : ""}
                    </span>
                    <span className="shrink-0 font-medium text-silver">
                      ৳{item.lineTotalBdt}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 space-y-1 border-t border-white/10 pt-3 text-xs">
                <div className="flex justify-between text-muted-foreground">
                  <span>Subtotal</span>
                  <span>৳{order.subtotalBdt}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Delivery</span>
                  <span>
                    {order.deliveryFeePendingCall
                      ? "Confirmed by phone"
                      : order.deliveryFeeBdt === 0
                        ? "Free"
                        : `৳${order.deliveryFeeBdt}`}
                  </span>
                </div>
                <div className="flex justify-between pt-1 text-sm font-bold text-silver">
                  <span>Total (COD)</span>
                  <span>
                    ৳{order.totalBdt}
                    {order.deliveryFeePendingCall ? " + delivery" : ""}
                  </span>
                </div>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-xs text-orange">
                {error}
              </p>
            )}

            {order.status === "pending" && (
              <div className="border-t border-white/10 pt-4">
                {!showCancelConfirm ? (
                  <button
                    type="button"
                    onClick={() => setShowCancelConfirm(true)}
                    className="min-h-10 w-full cursor-pointer rounded-xl border border-white/20 px-4 text-xs font-semibold text-muted-foreground hover:border-orange hover:text-orange"
                  >
                    Cancel Order
                  </button>
                ) : (
                  <div className="space-y-2.5 rounded-xl border border-orange/40 bg-background/70 p-3.5">
                    <p className="text-xs font-medium text-silver">
                      Cancel this pending order?
                    </p>
                    <input
                      type="text"
                      maxLength={200}
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Optional reason"
                      className="w-full rounded-lg border border-white/15 bg-background px-3 py-2 text-base sm:text-sm text-silver"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={handleCancelOrder}
                        className="min-h-9 flex-1 cursor-pointer rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-60"
                      >
                        {cancelling ? "Cancelling..." : "Confirm Cancel"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCancelConfirm(false)}
                        className="min-h-9 cursor-pointer rounded-lg border border-white/15 px-3 text-xs text-silver"
                      >
                        Keep Order
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
