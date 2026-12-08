"use client";

import { ShoppingBag } from "lucide-react";
import { useOptionalCart } from "@/components/ordering/cart-provider";
import { cn } from "@/lib/utils";

export function MyOrdersNavButton({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const cart = useOptionalCart();
  const count = cart?.totalCount ?? 0;
  const hasSavedOrders = (cart?.savedOrders.length ?? 0) > 0;

  const handleClick = () => {
    cart?.openOrdersModal(count > 0 ? "cart" : hasSavedOrders ? "status" : "cart");
  };

  if (compact) {
    return (
      <button
        type="button"
        onClick={handleClick}
        aria-label={count > 0 ? `My Orders (${count} items)` : "My Orders"}
        className={cn(
          "relative flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full px-2.5 text-silver transition-colors hover:bg-primary/15 hover:text-orange focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-silver",
          count > 0 && "bg-primary/15 text-orange",
          className,
        )}
      >
        <ShoppingBag size={20} strokeWidth={2} aria-hidden="true" />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
            {count}
          </span>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={count > 0 ? `My Orders (${count} items)` : "My Orders"}
      className={cn(
        "relative inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-orange/50 bg-surface/90 px-4 py-2 text-xs font-semibold text-silver transition-all hover:border-orange hover:bg-orange/15 hover:text-orange focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-silver sm:text-sm",
        className,
      )}
    >
      <ShoppingBag className="size-4 text-orange" aria-hidden="true" />
      <span>My Orders</span>
      {count > 0 && (
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
          {count}
        </span>
      )}
    </button>
  );
}
