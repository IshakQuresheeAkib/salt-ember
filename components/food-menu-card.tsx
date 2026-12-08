"use client";

import { useState } from "react";
import Image from "next/image";
import { Flame, Minus, Plus, Sparkles, Utensils } from "lucide-react";
import { useOptionalCart } from "@/components/ordering/cart-provider";
import type { FoodItem } from "@/lib/constants/food-menu-data";
import { cn } from "@/lib/utils";
import type { MenuVariantDto } from "@/shared/menu";

export interface FoodMenuCardDish extends FoodItem {
  basePriceBdt?: number;
  isAvailable?: boolean;
  variants?: MenuVariantDto[];
}

export interface FoodMenuCardProps {
  dish: FoodMenuCardDish;
  className?: string;
}

function parseFallbackPriceBdt(priceLabel: string): number {
  const match = priceLabel.match(/\d+/);
  return match ? Number(match[0]) : 0;
}

export function FoodMenuCard({ dish, className }: FoodMenuCardProps) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);
  const cart = useOptionalCart();

  const variants = dish.variants ?? [];
  const defaultVariant =
    variants.find((v) => v.isDefault && v.isAvailable) ??
    variants.find((v) => v.isAvailable) ??
    variants[0] ??
    null;

  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(
    defaultVariant?.id ?? null,
  );

  const activeVariant =
    variants.find((v) => v.id === selectedVariantId) ?? defaultVariant;

  const isDishAvailable = dish.isAvailable !== false;
  const isVariantAvailable = activeVariant ? activeVariant.isAvailable : true;
  const isSoldOut = !isDishAvailable || !isVariantAvailable;

  const activePriceBdt = activeVariant
    ? activeVariant.priceBdt
    : (dish.basePriceBdt ?? parseFallbackPriceBdt(dish.price));

  const quantity = cart
    ? cart.getItemQuantity(dish.id, activeVariant?.id ?? null)
    : 0;

  const handleAdd = () => {
    if (isSoldOut || !cart) return;
    cart.addItem({
      menuItemId: dish.id,
      variantId: activeVariant?.id ?? null,
      variantLabel: activeVariant?.label ?? null,
      name: dish.name,
      unitPriceBdt: activePriceBdt,
      imageUrl: dish.image ?? null,
    });
  };

  return (
    <article
      className={cn(
        "group relative flex flex-col justify-between rounded-2xl p-4 mb-10 pt-0",
        "bg-[rgba(249,129,29,0.09)] backdrop-blur-sm [-webkit-backdrop-filter:blur(8px)]",
        "border border-transparent hover:border-orange/40",
        "shadow-[0_4px_30px_rgba(0,0,0,0.1)]",
        "hover:shadow-[0_20px_40px_rgba(0,0,0,0.5),0_0_30px_rgba(249,129,29,0.2)]",
        "transition-all duration-400 ease-out hover:-translate-y-2",
        "before:pointer-events-none before:absolute before:inset-x-6 before:top-0 before:h-px before:bg-gradient-to-r before:from-transparent before:via-white/20 before:to-transparent",
        isSoldOut && "opacity-75",
        className,
      )}
    >
      <div>
        {/* Visual Circular Dish Header - Positioned at top of card */}
        <div className="relative mx-auto -mt-20 h-40 w-40 sm:h-44 sm:w-44 lg:h-48 lg:w-48 shrink-0">
          <div className="relative h-full w-full transition-transform duration-500 ease-out group-hover:scale-105 group-hover:rotate-2">
            <div className="relative h-full w-full">
              {dish.image && !imageError ? (
                <>
                  {!imageLoaded && (
                    <div className="absolute inset-0 animate-pulse" />
                  )}
                  <Image
                    src={dish.image}
                    alt={dish.name}
                    fill
                    sizes="(max-width: 640px) 250px, (max-width: 1024px) 350px, 400px"
                    unoptimized={dish.image.includes("googleusercontent.com")}
                    loading="lazy"
                    onLoad={() => setImageLoaded(true)}
                    onError={() => setImageError(true)}
                    className={cn(
                      "object-contain transition-all duration-700 ease-out group-hover:scale-110",
                      imageLoaded ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <div className="pointer-events-none absolute inset-0" />
                </>
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-neutral-800 to-neutral-900 text-center">
                  <Utensils className="h-8 w-8 text-orange/80" />
                  <span className="mt-1 text-[9px] tracking-widest text-silver/60 uppercase">
                    Salt &amp; Ember
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="pointer-events-none absolute -bottom-2 inset-x-4 h-6 bg-black/40 blur-md" />
        </div>

        {/* Content Details: Badges, Title, and Description */}
        <div className="mt-5 flex flex-col">
          {(dish.isPopular || dish.isSpicy) && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {dish.isPopular && (
                <span className="inline-flex items-center gap-1 rounded-full bg-orange/15 px-2.5 py-0.5 text-[10px] font-semibold text-orange border border-orange/30">
                  <Sparkles className="h-2.5 w-2.5" />
                  Popular
                </span>
              )}
              {dish.isSpicy && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-red-400 border border-red-500/30">
                  <Flame className="h-2.5 w-2.5 text-red-400" />
                  Spicy
                </span>
              )}
            </div>
          )}

          <h4 className="font-heading text-xl sm:text-[22px] font-bold leading-tight tracking-tight text-silver transition-colors duration-200 group-hover:text-orange">
            {dish.name}
          </h4>

          {(dish.portion || dish.description) && (
            <p className="mt-1.5 text-xs sm:text-[13px] leading-relaxed text-muted-foreground line-clamp-2">
              {dish.portion && dish.description
                ? `${dish.portion} • ${dish.description}`
                : dish.portion || dish.description}
            </p>
          )}
        </div>
      </div>

      {/* Card Footer: Inline Variant Pills, Price, and 90%-Width Add to Dish CTA */}
      <div className="mt-5 flex flex-col gap-3 border-t border-white/10 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-sans text-lg sm:text-xl font-bold tracking-tight text-silver">
            {activeVariant ? `৳${activeVariant.priceBdt}` : dish.price}
          </span>

          {variants.length > 0 && (
            <div
              role="group"
              aria-label={`Choose size for ${dish.name}`}
              className="flex flex-wrap items-center gap-1.5"
            >
              {variants.map((variant) => {
                const selected = activeVariant?.id === variant.id;
                return (
                  <button
                    key={variant.id}
                    type="button"
                    disabled={!variant.isAvailable}
                    onClick={() => setSelectedVariantId(variant.id)}
                    aria-pressed={selected}
                    className={cn(
                      "cursor-pointer rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors",
                      selected
                        ? "border-orange bg-orange/20 text-orange"
                        : "border-white/15 bg-background/50 text-silver/80 hover:border-orange/50 hover:text-silver",
                      !variant.isAvailable && "cursor-not-allowed line-through opacity-40",
                    )}
                  >
                    {variant.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {isSoldOut ? (
          <button
            type="button"
            disabled
            className="mx-auto flex min-h-11 w-[90%] cursor-not-allowed items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-muted-foreground"
          >
            Sold Out
          </button>
        ) : quantity > 0 ? (
          <div className="mx-auto flex min-h-11 w-[90%] items-center justify-between rounded-xl border border-orange/60 bg-orange/15 px-2 text-silver">
            <button
              type="button"
              onClick={() =>
                cart?.setQuantity(dish.id, activeVariant?.id ?? null, quantity - 1)
              }
              aria-label={`Decrease quantity of ${dish.name}`}
              className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-silver transition-colors hover:bg-orange/25 hover:text-orange"
            >
              <Minus className="size-4" aria-hidden="true" />
            </button>
            <span className="text-sm font-bold tabular-nums">{quantity} in Dish</span>
            <button
              type="button"
              onClick={handleAdd}
              aria-label={`Increase quantity of ${dish.name}`}
              className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-silver transition-colors hover:bg-orange/25 hover:text-orange"
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleAdd}
            className="mx-auto flex min-h-11 w-[90%] cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-all hover:opacity-90 active:scale-[0.98]"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>Add to Dish</span>
          </button>
        )}
      </div>
    </article>
  );
}
