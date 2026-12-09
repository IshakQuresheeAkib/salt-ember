"use client";

import Link from "next/link";
import {
  Clock,
  ExternalLink,
  Minus,
  Plus,
  RefreshCw,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useCart } from "@/components/ordering/cart-provider";
import { CheckoutForm } from "@/components/ordering/checkout-form";
import { OrderSuccessView } from "@/components/ordering/order-success";
import {
  ORDER_STATUS_LABELS,
  type PublicOrderDto,
} from "@/shared/orders";

const AUTO_REFRESH_COOLDOWN_MS = 20_000;

export default function MyOrdersModal() {
  const {
    items,
    savedOrders,
    subtotalBdt,
    storeSettings,
    storeState,
    isModalOpen,
    modalTab,
    setModalTab,
    setQuantity,
    removeItem,
    closeOrdersModal,
  } = useCart();

  const [step, setStep] = useState<"browse" | "checkout" | "success">("browse");
  const [placedOrder, setPlacedOrder] = useState<PublicOrderDto | null>(null);
  const [liveOrders, setLiveOrders] = useState<Record<string, PublicOrderDto>>({});
  const [loadingStatuses, setLoadingStatuses] = useState(false);
  const [statusRefreshTick, setStatusRefreshTick] = useState(0);
  const lastFetchedAtRef = useRef<number>(0);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const [lookupCode, setLookupCode] = useState("");
  const [lookupPhone, setLookupPhone] = useState("");
  const [lookupResult, setLookupResult] = useState<PublicOrderDto | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const handleClose = useCallback(() => {
    setStep("browse");
    closeOrdersModal();
  }, [closeOrdersModal]);

  useEffect(() => {
    if (!isModalOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isModalOpen, handleClose]);

  useEffect(() => {
    if (!isModalOpen || modalTab !== "status" || step !== "browse" || savedOrders.length === 0) {
      return;
    }

    const nowMs = Date.now();
    if (statusRefreshTick === 0 && nowMs - lastFetchedAtRef.current < AUTO_REFRESH_COOLDOWN_MS) {
      return;
    }
    lastFetchedAtRef.current = nowMs;

    let active = true;
    Promise.allSettled(
      savedOrders.slice(0, 5).map(async (ref) => {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(ref.orderCode)}?phone=${encodeURIComponent(ref.phone)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return null;
        const data = (await res.json()) as { order: PublicOrderDto };
        return data.order;
      }),
    )
      .then((results) => {
        if (!active) return;
        const next: Record<string, PublicOrderDto> = {};
        for (const r of results) {
          if (r.status === "fulfilled" && r.value) {
            next[r.value.orderCode] = r.value;
          }
        }
        setLiveOrders((prev) => ({ ...prev, ...next }));
      })
      .finally(() => {
        if (active) setLoadingStatuses(false);
      });

    return () => {
      active = false;
    };
  }, [isModalOpen, modalTab, step, savedOrders, statusRefreshTick]);

  function handleRefreshStatuses() {
    if (savedOrders.length === 0) return;
    lastFetchedAtRef.current = 0;
    setLoadingStatuses(true);
    setStatusRefreshTick((n) => n + 1);
  }

  async function handleManualLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLookupError(null);
    setLookupResult(null);
    setLookingUp(true);
    try {
      const code = lookupCode.trim().toUpperCase();
      const res = await fetch(
        `/api/orders/${encodeURIComponent(code)}?phone=${encodeURIComponent(lookupPhone.trim())}`,
        { cache: "no-store" },
      );
      if (res.status === 404) {
        setLookupError("Order not found. Check your order code and phone number.");
        return;
      }
      if (res.status === 429) {
        setLookupError("Too many status checks. Please wait a minute and try again.");
        return;
      }
      if (!res.ok) {
        setLookupError("Order tracking is temporarily unavailable. Please try again.");
        return;
      }
      const data = (await res.json()) as { order: PublicOrderDto };
      setLookupResult(data.order);
    } catch {
      setLookupError("Network error while looking up order.");
    } finally {
      setLookingUp(false);
    }
  }

  if (!isModalOpen) return null;

  const belowMinOrder =
    storeSettings.minOrderBdt > 0 && subtotalBdt < storeSettings.minOrderBdt;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="My Orders"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="flex max-h-[90svh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-orange/30 bg-surface text-silver shadow-2xl sm:rounded-3xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2">
            <ShoppingBag className="size-5 text-orange" aria-hidden="true" />
            <h2 className="font-heading text-xl font-bold text-silver">
              {step === "checkout"
                ? "Checkout"
                : step === "success"
                  ? "Order Confirmed"
                  : "My Orders"}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            aria-label="Close My Orders"
            className="flex size-9 cursor-pointer items-center justify-center rounded-full border border-white/15 text-silver hover:border-orange hover:text-orange"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        {step === "browse" && (
          <div role="tablist" className="grid grid-cols-2 border-b border-white/10">
            <button
              type="button"
              role="tab"
              aria-selected={modalTab === "cart"}
              onClick={() => setModalTab("cart")}
              className={`cursor-pointer py-3 text-xs font-semibold transition-colors sm:text-sm ${
                modalTab === "cart"
                  ? "border-b-2 border-orange text-orange"
                  : "text-muted-foreground hover:text-silver"
              }`}
            >
              My Dish ({items.reduce((s, i) => s + i.quantity, 0)})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={modalTab === "status"}
              onClick={() => setModalTab("status")}
              className={`cursor-pointer py-3 text-xs font-semibold transition-colors sm:text-sm ${
                modalTab === "status"
                  ? "border-b-2 border-orange text-orange"
                  : "text-muted-foreground hover:text-silver"
              }`}
            >
              Order Status ({savedOrders.length})
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {step === "checkout" ? (
            <CheckoutForm
              onBack={() => setStep("browse")}
              onSuccess={(order) => {
                setPlacedOrder(order);
                setStep("success");
              }}
            />
          ) : step === "success" && placedOrder ? (
            <OrderSuccessView
              order={placedOrder}
              onViewOrders={() => {
                setStep("browse");
                setModalTab("status");
              }}
              onClose={handleClose}
            />
          ) : modalTab === "cart" ? (
            items.length === 0 ? (
              <div className="py-10 text-center">
                <ShoppingBag className="mx-auto size-10 text-muted-foreground/40" />
                <p className="mt-3 text-sm font-medium text-silver">Your dish is empty</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Tap &ldquo;Add to Dish&rdquo; on any menu item to start your COD order.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {!storeState.isOpen && (
                  <p className="rounded-xl border border-orange/60 bg-orange/15 px-3.5 py-2.5 text-xs text-foreground">
                    {storeState.message ?? "Store is currently closed for online orders."}
                  </p>
                )}

                {belowMinOrder && (
                  <p className="rounded-xl border border-orange/60 bg-orange/15 px-3.5 py-2.5 text-xs text-foreground">
                    Minimum order amount is ৳{storeSettings.minOrderBdt}.
                  </p>
                )}

                {items.map((item) => (
                  <div
                    key={`${item.menuItemId}::${item.variantId ?? ""}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-background/60 p-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-silver">
                        {item.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {item.variantLabel ? `${item.variantLabel} • ` : ""}৳
                        {item.unitPriceBdt} each
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setQuantity(item.menuItemId, item.variantId, item.quantity - 1)
                        }
                        aria-label={`Decrease ${item.name}`}
                        className="flex size-8 cursor-pointer items-center justify-center rounded-lg border border-white/15 hover:border-orange hover:text-orange"
                      >
                        <Minus className="size-3.5" />
                      </button>
                      <span className="w-6 text-center text-sm font-bold tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={item.quantity >= 25}
                        onClick={() =>
                          setQuantity(item.menuItemId, item.variantId, item.quantity + 1)
                        }
                        aria-label={`Increase ${item.name}`}
                        className="flex size-8 cursor-pointer items-center justify-center rounded-lg border border-white/15 hover:border-orange hover:text-orange disabled:opacity-40"
                      >
                        <Plus className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(item.menuItemId, item.variantId)}
                        aria-label={`Remove ${item.name}`}
                        className="ml-1 flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:text-orange"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
                  <span className="text-sm text-muted-foreground">Subtotal</span>
                  <span className="text-lg font-bold text-silver">৳{subtotalBdt}</span>
                </div>

                <button
                  type="button"
                  disabled={belowMinOrder}
                  onClick={() => setStep("checkout")}
                  className="mt-2 min-h-12 w-full cursor-pointer rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Proceed to COD Checkout
                </button>
              </div>
            )
          ) : (
            <div className="space-y-5">
              {savedOrders.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                      Recent Orders on This Device
                    </h3>
                    <button
                      type="button"
                      onClick={handleRefreshStatuses}
                      disabled={loadingStatuses}
                      className="inline-flex cursor-pointer items-center gap-1 text-xs text-orange hover:underline disabled:opacity-60"
                    >
                      <RefreshCw className="size-3" />
                      {loadingStatuses ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>

                  {savedOrders.map((ref) => {
                    const live = liveOrders[ref.orderCode];
                    return (
                      <Link
                        key={ref.orderCode}
                        href={`/order/${ref.orderCode}`}
                        onClick={handleClose}
                        className="flex items-center justify-between rounded-xl border border-white/10 bg-background/60 p-3.5 transition-colors hover:border-orange/60"
                      >
                        <div>
                          <p className="font-mono text-sm font-bold text-orange">
                            {ref.orderCode}
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Clock className="size-3" />
                            {live ? ORDER_STATUS_LABELS[live.status] : "Tap to view status"}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 text-xs font-semibold text-silver">
                          {live && <span>৳{live.totalBdt}</span>}
                          <ExternalLink className="size-4 text-muted-foreground" />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}

              <form
                onSubmit={handleManualLookup}
                className="space-y-3 rounded-xl border border-white/10 bg-background/50 p-4"
              >
                <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  Look Up an Order
                </h3>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    required
                    value={lookupCode}
                    onChange={(e) => setLookupCode(e.target.value)}
                    placeholder="SE-XXXXXX"
                    className="rounded-lg border border-white/15 bg-background px-3 py-2 text-base sm:text-sm text-silver"
                  />
                  <input
                    type="tel"
                    required
                    value={lookupPhone}
                    onChange={(e) => setLookupPhone(e.target.value)}
                    placeholder="017XXXXXXXX"
                    className="rounded-lg border border-white/15 bg-background px-3 py-2 text-base sm:text-sm text-silver"
                  />
                </div>
                <button
                  type="submit"
                  disabled={lookingUp}
                  className="min-h-10 w-full cursor-pointer rounded-lg border border-orange/60 bg-orange/15 px-3 text-xs font-semibold text-orange hover:bg-orange/25 disabled:opacity-60"
                >
                  {lookingUp ? "Checking..." : "Check Status"}
                </button>
                {lookupError && (
                  <p role="alert" className="text-xs text-orange">
                    {lookupError}
                  </p>
                )}
                {lookupResult && (
                  <Link
                    href={`/order/${lookupResult.orderCode}`}
                    onClick={handleClose}
                    className="flex items-center justify-between rounded-lg border border-orange/40 bg-surface p-3 text-xs"
                  >
                    <span>
                      <strong className="font-mono text-orange">
                        {lookupResult.orderCode}
                      </strong>{" "}
                      — {ORDER_STATUS_LABELS[lookupResult.status]}
                    </span>
                    <ExternalLink className="size-3.5 text-orange" />
                  </Link>
                )}
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
