"use client";

import dynamic from "next/dynamic";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_STORE_SETTINGS,
  isStoreOpenNow,
  type StoreOpenState,
  type StoreSettingsDto,
} from "@/shared/menu";
import type { PriceChangedItemDetail, SavedOrderRef } from "@/shared/orders";

export const CART_STORAGE_KEY = "se_cart_v1";
export const SAVED_ORDERS_STORAGE_KEY = "se_saved_orders_v1";
const MAX_SAVED_ORDERS = 10;

export interface CartItem {
  menuItemId: string;
  variantId: string | null;
  variantLabel: string | null;
  name: string;
  unitPriceBdt: number;
  quantity: number;
  imageUrl?: string | null;
}

export type OrdersModalTab = "cart" | "status";

interface CartContextValue {
  items: CartItem[];
  savedOrders: SavedOrderRef[];
  totalCount: number;
  subtotalBdt: number;
  storeSettings: StoreSettingsDto;
  storeState: StoreOpenState;
  isModalOpen: boolean;
  modalTab: OrdersModalTab;
  addItem: (item: Omit<CartItem, "quantity">) => void;
  setQuantity: (menuItemId: string, variantId: string | null, quantity: number) => void;
  removeItem: (menuItemId: string, variantId: string | null) => void;
  applyPriceUpdates: (updates: PriceChangedItemDetail[]) => void;
  updateSccDeliveryFee: (feeBdt: number) => void;
  clearCart: () => void;
  getItemQuantity: (menuItemId: string, variantId: string | null) => number;
  openOrdersModal: (tab?: OrdersModalTab) => void;
  closeOrdersModal: () => void;
  setModalTab: (tab: OrdersModalTab) => void;
  savePlacedOrder: (ref: SavedOrderRef) => void;
}

const MyOrdersModal = dynamic(() => import("./my-orders-modal"), {
  ssr: false,
});

const CartContext = createContext<CartContextValue | null>(null);

function lineKey(menuItemId: string, variantId: string | null): string {
  return `${menuItemId}::${variantId ?? ""}`;
}

export function readSavedOrdersFromStorage(): SavedOrderRef[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SAVED_ORDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (o): o is SavedOrderRef =>
          Boolean(o) &&
          typeof o.orderCode === "string" &&
          typeof o.phone === "string" &&
          typeof o.createdAt === "string",
      )
      .slice(0, MAX_SAVED_ORDERS);
  } catch {
    return [];
  }
}

function readCartFromStorage(): CartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (i): i is CartItem =>
        Boolean(i) &&
        typeof i.menuItemId === "string" &&
        typeof i.name === "string" &&
        typeof i.unitPriceBdt === "number" &&
        Number.isFinite(i.unitPriceBdt) &&
        i.unitPriceBdt >= 0 &&
        typeof i.quantity === "number" &&
        Number.isInteger(i.quantity) &&
        i.quantity > 0 &&
        i.quantity <= 25,
    );
  } catch {
    return [];
  }
}

export function CartProvider({
  children,
  settings = DEFAULT_STORE_SETTINGS,
  store,
}: {
  children: ReactNode;
  settings?: StoreSettingsDto;
  store?: StoreOpenState;
}) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [savedOrders, setSavedOrders] = useState<SavedOrderRef[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [hasOpenedModal, setHasOpenedModal] = useState(false);
  const [modalTab, setModalTab] = useState<OrdersModalTab>("cart");
  const [liveSettings, setLiveSettings] = useState<StoreSettingsDto>(settings);
  const [storeState, setStoreState] = useState<StoreOpenState>(
    () => store ?? isStoreOpenNow(settings),
  );

  useEffect(() => {
    // Hydrate client-only cart/order state after mount to avoid SSR mismatch
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setItems(readCartFromStorage());
    setSavedOrders(readSavedOrdersFromStorage());
    setStoreState(isStoreOpenNow(liveSettings));
    setHydrated(true);

    const timer = window.setInterval(() => {
      setStoreState(isStoreOpenNow(liveSettings));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [liveSettings]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore private-mode storage errors
    }
  }, [items, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(SAVED_ORDERS_STORAGE_KEY, JSON.stringify(savedOrders));
    } catch {
      // Ignore private-mode storage errors
    }
  }, [savedOrders, hydrated]);

  const addItem = useCallback((incoming: Omit<CartItem, "quantity">) => {
    setItems((prev) => {
      const key = lineKey(incoming.menuItemId, incoming.variantId);
      const idx = prev.findIndex((i) => lineKey(i.menuItemId, i.variantId) === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          unitPriceBdt: incoming.unitPriceBdt,
          quantity: Math.min(25, next[idx].quantity + 1),
        };
        return next;
      }
      return [...prev, { ...incoming, quantity: 1 }];
    });
  }, []);

  const setQuantity = useCallback(
    (menuItemId: string, variantId: string | null, quantity: number) => {
      setItems((prev) => {
        const key = lineKey(menuItemId, variantId);
        if (quantity <= 0) {
          return prev.filter((i) => lineKey(i.menuItemId, i.variantId) !== key);
        }
        return prev.map((i) =>
          lineKey(i.menuItemId, i.variantId) === key
            ? { ...i, quantity: Math.min(25, quantity) }
            : i,
        );
      });
    },
    [],
  );

  const removeItem = useCallback((menuItemId: string, variantId: string | null) => {
    setItems((prev) =>
      prev.filter((i) => lineKey(i.menuItemId, i.variantId) !== lineKey(menuItemId, variantId)),
    );
  }, []);

  const applyPriceUpdates = useCallback((updates: PriceChangedItemDetail[]) => {
    if (updates.length === 0) return;
    const priceMap = new Map(
      updates.map((u) => [lineKey(u.menuItemId, u.variantId), u.actualUnitPriceBdt]),
    );
    setItems((prev) =>
      prev.map((i) => {
        const updated = priceMap.get(lineKey(i.menuItemId, i.variantId));
        return updated !== undefined ? { ...i, unitPriceBdt: updated } : i;
      }),
    );
  }, []);

  const updateSccDeliveryFee = useCallback((feeBdt: number) => {
    setLiveSettings((prev) => ({
      ...prev,
      sccDeliveryFeeBdt: feeBdt,
      freeDeliveryMinBdt: feeBdt > 0 ? null : prev.freeDeliveryMinBdt,
    }));
  }, []);

  const clearCart = useCallback(() => setItems([]), []);

  const getItemQuantity = useCallback(
    (menuItemId: string, variantId: string | null) => {
      const key = lineKey(menuItemId, variantId);
      return items.find((i) => lineKey(i.menuItemId, i.variantId) === key)?.quantity ?? 0;
    },
    [items],
  );

  const openOrdersModal = useCallback(
    (tab: OrdersModalTab = "cart") => {
      setStoreState(isStoreOpenNow(liveSettings));
      setModalTab(tab);
      setHasOpenedModal(true);
      setIsModalOpen(true);
    },
    [liveSettings],
  );

  const closeOrdersModal = useCallback(() => setIsModalOpen(false), []);

  const savePlacedOrder = useCallback((ref: SavedOrderRef) => {
    setSavedOrders((prev) => {
      const deduped = prev.filter((o) => o.orderCode !== ref.orderCode);
      return [ref, ...deduped].slice(0, MAX_SAVED_ORDERS);
    });
  }, []);

  const totalCount = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items],
  );
  const subtotalBdt = useMemo(
    () => items.reduce((sum, item) => sum + item.unitPriceBdt * item.quantity, 0),
    [items],
  );

  const value = useMemo<CartContextValue>(
    () => ({
      items,
      savedOrders,
      totalCount,
      subtotalBdt,
      storeSettings: liveSettings,
      storeState,
      isModalOpen,
      modalTab,
      addItem,
      setQuantity,
      removeItem,
      applyPriceUpdates,
      updateSccDeliveryFee,
      clearCart,
      getItemQuantity,
      openOrdersModal,
      closeOrdersModal,
      setModalTab,
      savePlacedOrder,
    }),
    [
      items,
      savedOrders,
      totalCount,
      subtotalBdt,
      liveSettings,
      storeState,
      isModalOpen,
      modalTab,
      addItem,
      setQuantity,
      removeItem,
      applyPriceUpdates,
      updateSccDeliveryFee,
      clearCart,
      getItemQuantity,
      openOrdersModal,
      closeOrdersModal,
      savePlacedOrder,
    ],
  );

  return (
    <CartContext.Provider value={value}>
      {children}
      {hasOpenedModal && <MyOrdersModal />}
    </CartContext.Provider>
  );
}

export function useOptionalCart(): CartContextValue | null {
  return useContext(CartContext);
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside CartProvider");
  return ctx;
}
