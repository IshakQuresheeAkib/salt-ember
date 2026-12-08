"use client";

import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useCart } from "@/components/ordering/cart-provider";
import { getMetaCookies } from "@/lib/pixel-tracker";
import { normalizeBdPhone } from "@/shared/bd-phone";
import {
  computeDeliveryFee,
  type PriceChangedItemDetail,
  type PublicOrderDto,
} from "@/shared/orders";
import { SCC_WARDS } from "@/shared/wards";

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          theme?: "dark" | "light" | "auto";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

const TURNSTILE_SITE_KEY = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "").trim();

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function CheckoutForm({
  onBack,
  onSuccess,
}: {
  onBack: () => void;
  onSuccess: (order: PublicOrderDto) => void;
}) {
  const {
    items,
    subtotalBdt,
    storeSettings,
    storeState,
    applyPriceUpdates,
    updateSccDeliveryFee,
    removeItem,
    clearCart,
    savePlacedOrder,
  } = useCart();

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [isSylhetCityCorp, setIsSylhetCityCorp] = useState(true);
  const [sccWardNumber, setSccWardNumber] = useState<string>("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileLoadError, setTurnstileLoadError] = useState<string | null>(null);
  const [unavailableItemId, setUnavailableItemId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetId = useRef<string | null>(null);
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null);

  function getOrCreateIdempotencyKey(): string {
    const signature = JSON.stringify({
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      isSylhetCityCorp,
      sccWardNumber: isSylhetCityCorp ? sccWardNumber : null,
      deliveryAddress: deliveryAddress.trim(),
      deliveryNotes: deliveryNotes.trim(),
      items: items.map((i) => [i.menuItemId, i.variantId, i.quantity, i.unitPriceBdt]),
    });
    if (!idempotencyRef.current || idempotencyRef.current.signature !== signature) {
      idempotencyRef.current = { signature, key: makeUuid() };
    }
    return idempotencyRef.current.key;
  }

  function resetTurnstileWidget() {
    if (turnstileWidgetId.current && window.turnstile) {
      window.turnstile.reset(turnstileWidgetId.current);
      setTurnstileToken(null);
    }
  }

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileRef.current) return;

    let cancelled = false;
    const mountWidget = () => {
      if (cancelled || !turnstileRef.current || !window.turnstile) return;
      if (turnstileWidgetId.current) {
        window.turnstile.remove(turnstileWidgetId.current);
      }
      setTurnstileLoadError(null);
      turnstileWidgetId.current = window.turnstile.render(turnstileRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "dark",
        callback: (token) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(null),
        "error-callback": () => {
          setTurnstileToken(null);
          setTurnstileLoadError("Security check failed to load. Disable blockers or retry.");
        },
      });
    };

    const onScriptError = () => {
      if (!cancelled) {
        setTurnstileLoadError(
          "Could not load Cloudflare security check. Check your connection or ad blocker.",
        );
      }
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src*="challenges.cloudflare.com/turnstile"]',
      );
      if (existingScript) {
        existingScript.addEventListener("load", mountWidget, { once: true });
        existingScript.addEventListener("error", onScriptError, { once: true });
      } else {
        const script = document.createElement("script");
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.addEventListener("load", mountWidget, { once: true });
        script.addEventListener("error", onScriptError, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetId.current && window.turnstile) {
        window.turnstile.remove(turnstileWidgetId.current);
        turnstileWidgetId.current = null;
      }
    };
  }, []);

  const fee = computeDeliveryFee(subtotalBdt, isSylhetCityCorp, storeSettings);
  const totalBdt = subtotalBdt + fee.deliveryFeeBdt;
  const belowMinOrder = storeSettings.minOrderBdt > 0 && subtotalBdt < storeSettings.minOrderBdt;
  const unavailableCartItem = unavailableItemId
    ? items.find((i) => i.menuItemId === unavailableItemId) ?? null
    : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setUnavailableItemId(null);

    if (!storeState.isOpen) {
      setError(storeState.message ?? "Store is currently closed for online orders.");
      return;
    }

    if (belowMinOrder) {
      setError(`Minimum order amount is ৳${storeSettings.minOrderBdt}.`);
      return;
    }

    const parsedPhone = normalizeBdPhone(customerPhone);
    if (!parsedPhone) {
      setError("Please enter a valid Bangladesh mobile number (e.g. 017XXXXXXXX).");
      return;
    }

    const wardNum = isSylhetCityCorp ? Number(sccWardNumber) : null;
    if (isSylhetCityCorp && (!Number.isInteger(wardNum) || wardNum! < 1 || wardNum! > 42)) {
      setError("Please select your Sylhet City Corporation ward (1–42).");
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError(
        turnstileLoadError ??
          "Please complete the security check below before placing your order.",
      );
      return;
    }

    const idempotencyKey = getOrCreateIdempotencyKey();
    setSubmitting(true);
    try {
      const { fbp, fbc } = getMetaCookies();
      const res = await fetch("/api/orders", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey,
          customerName: customerName.trim(),
          customerPhone: parsedPhone.display,
          isSylhetCityCorp,
          sccWardNumber: wardNum,
          deliveryAddress: deliveryAddress.trim(),
          deliveryNotes: deliveryNotes.trim() || undefined,
          items: items.map((i) => ({
            menuItemId: i.menuItemId,
            variantId: i.variantId,
            quantity: i.quantity,
            expectedUnitPriceBdt: i.unitPriceBdt,
          })),
          expectedSubtotalBdt: subtotalBdt,
          expectedDeliveryFeeBdt: fee.deliveryFeeBdt,
          turnstileToken: turnstileToken ?? undefined,
          fbp: fbp ?? undefined,
          fbc: fbc ?? undefined,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        order?: PublicOrderDto;
        error?: string;
        message?: string;
        itemId?: string;
        actualDeliveryFeeBdt?: number;
        items?: PriceChangedItemDetail[];
      } | null;

      if (res.ok && data?.order) {
        savePlacedOrder({
          orderCode: data.order.orderCode,
          phone: parsedPhone.display,
          createdAt: data.order.createdAt,
        });
        clearCart();
        onSuccess(data.order);
        return;
      }

      if (res.status === 409 && data?.error === "PRICE_CHANGED") {
        if (Array.isArray(data.items)) {
          applyPriceUpdates(data.items);
        }
        if (
          isSylhetCityCorp &&
          typeof data.actualDeliveryFeeBdt === "number" &&
          data.actualDeliveryFeeBdt !== fee.deliveryFeeBdt
        ) {
          updateSccDeliveryFee(data.actualDeliveryFeeBdt);
        }
        setError(
          data.message ??
            "Menu prices or delivery fee changed. Your total has been updated—please review and confirm again.",
        );
      } else if (res.status === 409 && data?.error === "ITEM_UNAVAILABLE") {
        const missingId = data.itemId ?? null;
        setUnavailableItemId(missingId);
        const matched = missingId ? items.find((i) => i.menuItemId === missingId) : null;
        setError(
          matched
            ? `"${matched.name}" is currently sold out. Please remove it to continue.`
            : data.message ?? "One or more items in your dish are currently sold out.",
        );
      } else {
        setError(data?.message ?? data?.error ?? "Could not place order. Please try again.");
      }

      resetTurnstileWidget();
    } catch {
      resetTurnstileWidget();
      setError("Network error. Please check your connection and tap Confirm again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-orange"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to My Dish
      </button>

      {!storeState.isOpen && (
        <p
          role="alert"
          className="rounded-xl border border-orange/70 bg-orange/15 px-3.5 py-2.5 text-xs text-foreground"
        >
          {storeState.message ?? "Store is currently closed for online orders."}
        </p>
      )}

      {belowMinOrder && (
        <p
          role="alert"
          className="rounded-xl border border-orange/70 bg-orange/15 px-3.5 py-2.5 text-xs text-foreground"
        >
          Minimum order amount is ৳{storeSettings.minOrderBdt}. Add ৳
          {storeSettings.minOrderBdt - subtotalBdt} more to checkout.
        </p>
      )}

      <div>
        <label htmlFor="checkout-name" className="block text-xs font-medium text-silver">
          Full Name
        </label>
        <input
          id="checkout-name"
          type="text"
          required
          minLength={2}
          maxLength={100}
          autoComplete="name"
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="Your full name"
          className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3 py-2.5 text-base sm:text-sm text-silver placeholder:text-muted-foreground/60"
        />
      </div>

      <div>
        <label htmlFor="checkout-phone" className="block text-xs font-medium text-silver">
          Mobile Number (Bangladesh)
        </label>
        <input
          id="checkout-phone"
          type="tel"
          required
          autoComplete="tel"
          value={customerPhone}
          onChange={(e) => setCustomerPhone(e.target.value)}
          placeholder="017XXXXXXXX"
          className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3 py-2.5 text-base sm:text-sm text-silver placeholder:text-muted-foreground/60"
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-silver">Delivery Area</legend>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setIsSylhetCityCorp(true)}
            aria-pressed={isSylhetCityCorp}
            className={`cursor-pointer rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${
              isSylhetCityCorp
                ? "border-orange bg-orange/20 text-orange"
                : "border-white/15 bg-background text-silver/80"
            }`}
          >
            Inside Sylhet City Corp
            <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
              Ward 1–42 (
              {computeDeliveryFee(subtotalBdt, true, storeSettings).deliveryFeeBdt === 0
                ? "Free"
                : `৳${storeSettings.sccDeliveryFeeBdt}`}
              )
            </span>
          </button>
          <button
            type="button"
            onClick={() => setIsSylhetCityCorp(false)}
            aria-pressed={!isSylhetCityCorp}
            className={`cursor-pointer rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${
              !isSylhetCityCorp
                ? "border-orange bg-orange/20 text-orange"
                : "border-white/15 bg-background text-silver/80"
            }`}
          >
            Outside Sylhet City
            <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
              Fee confirmed by phone
            </span>
          </button>
        </div>
      </fieldset>

      {isSylhetCityCorp && (
        <div>
          <label htmlFor="checkout-ward" className="block text-xs font-medium text-silver">
            SCC Ward Number
          </label>
          <select
            id="checkout-ward"
            required
            value={sccWardNumber}
            onChange={(e) => setSccWardNumber(e.target.value)}
            className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3 py-2.5 text-base sm:text-sm text-silver"
          >
            <option value="" disabled>
              Select your ward (1–42)
            </option>
            {SCC_WARDS.map((ward) => (
              <option key={ward} value={String(ward)}>
                Ward {ward}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label htmlFor="checkout-address" className="block text-xs font-medium text-silver">
          Delivery Address
        </label>
        <textarea
          id="checkout-address"
          required
          minLength={5}
          maxLength={300}
          rows={2}
          value={deliveryAddress}
          onChange={(e) => setDeliveryAddress(e.target.value)}
          placeholder="House, road, area, landmark"
          className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3 py-2 text-base sm:text-sm text-silver placeholder:text-muted-foreground/60"
        />
      </div>

      <div>
        <label htmlFor="checkout-notes" className="block text-xs font-medium text-silver">
          Delivery Notes (optional)
        </label>
        <input
          id="checkout-notes"
          type="text"
          maxLength={300}
          value={deliveryNotes}
          onChange={(e) => setDeliveryNotes(e.target.value)}
          placeholder="Spice level, gate instructions, etc."
          className="mt-1 w-full rounded-lg border border-white/15 bg-background px-3 py-2.5 text-base sm:text-sm text-silver placeholder:text-muted-foreground/60"
        />
      </div>

      {TURNSTILE_SITE_KEY && (
        <div className="flex flex-col items-center gap-1.5 pt-1">
          <div ref={turnstileRef} />
          {turnstileLoadError && (
            <p role="alert" className="text-xs text-orange">
              {turnstileLoadError}
            </p>
          )}
        </div>
      )}

      <div className="rounded-xl border border-white/10 bg-background/70 p-3.5 text-sm">
        <div className="flex justify-between text-muted-foreground">
          <span>Subtotal</span>
          <span>৳{subtotalBdt}</span>
        </div>
        <div className="mt-1 flex justify-between text-muted-foreground">
          <span>Delivery</span>
          <span>
            {fee.deliveryFeePendingCall
              ? "Confirmed by phone"
              : fee.deliveryFeeBdt === 0
                ? "Free"
                : `৳${fee.deliveryFeeBdt}`}
          </span>
        </div>
        <div className="mt-2 flex justify-between border-t border-white/10 pt-2 font-bold text-silver">
          <span>Total (Cash on Delivery)</span>
          <span>
            ৳{totalBdt}
            {fee.deliveryFeePendingCall ? " + delivery" : ""}
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange/70 bg-orange/15 px-3.5 py-2.5 text-xs text-foreground"
        >
          <span>{error}</span>
          {unavailableCartItem && (
            <button
              type="button"
              onClick={() => {
                removeItem(unavailableCartItem.menuItemId, unavailableCartItem.variantId);
                setUnavailableItemId(null);
                setError(null);
              }}
              className="cursor-pointer rounded-md border border-orange px-2 py-1 text-[11px] font-semibold text-orange hover:bg-orange/20"
            >
              Remove item
            </button>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting || !storeState.isOpen || belowMinOrder || items.length === 0}
        className="flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <ShieldCheck className="size-4" aria-hidden="true" />
        <span>{submitting ? "Placing Order..." : "Confirm Cash-on-Delivery Order"}</span>
      </button>
    </form>
  );
}
