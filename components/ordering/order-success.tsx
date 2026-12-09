"use client";

import Link from "next/link";
import { Check, CheckCircle2, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import type { PublicOrderDto } from "@/shared/orders";

export function OrderSuccessView({
  order,
  onViewOrders,
  onClose,
}: {
  order: PublicOrderDto;
  onViewOrders: () => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(order.orderCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  }

  return (
    <div className="space-y-5 py-2 text-center">
      <div className="mx-auto flex size-14 items-center justify-center rounded-full border border-orange/40 bg-orange/15 text-orange">
        <CheckCircle2 className="size-8" aria-hidden="true" />
      </div>

      <div>
        <h3 className="font-heading text-2xl font-bold text-silver">Order Received!</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Thank you, {order.customerName}. Our kitchen will confirm shortly.
        </p>
      </div>

      <div className="rounded-xl border border-orange/40 bg-background/80 p-4">
        <p className="text-[11px] tracking-widest text-muted-foreground uppercase">
          Your Order Code
        </p>
        <div className="mt-1 flex items-center justify-center gap-2">
          <span className="font-mono text-2xl font-bold tracking-wider text-orange">
            {order.orderCode}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy order code"
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-white/15 text-silver hover:border-orange hover:text-orange"
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Total (COD): <strong className="text-silver">৳{order.totalBdt}</strong>
          {order.deliveryFeePendingCall ? " + delivery fee confirmed by phone" : ""}
        </p>
      </div>

      <div className="flex flex-col gap-2.5">
        <Link
          href={`/order/${order.orderCode}`}
          onClick={onClose}
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          <span>Track Order Status</span>
          <ExternalLink className="size-4" aria-hidden="true" />
        </Link>
        <button
          type="button"
          onClick={onViewOrders}
          className="min-h-11 w-full cursor-pointer rounded-xl border border-white/15 px-4 text-sm font-medium text-silver hover:border-orange hover:text-orange"
        >
          View My Saved Orders
        </button>
      </div>
    </div>
  );
}
