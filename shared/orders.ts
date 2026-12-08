import { normalizeBdPhone } from "./bd-phone.ts";
import type { StoreSettingsDto } from "./menu.ts";
import { isValidSccWard } from "./wards.ts";

export type OrderStatus =
  | "pending"
  | "accepted"
  | "rider_on_the_way"
  | "delivered"
  | "cancelled";

export type OrderActorType = "customer" | "admin" | "system";

export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["accepted", "cancelled"],
  accepted: ["rider_on_the_way", "cancelled"],
  rider_on_the_way: ["delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: "Pending Confirmation",
  accepted: "Accepted & Preparing",
  rider_on_the_way: "Rider on the Way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_STATUS_TRANSITIONS[from].includes(to);
}

export interface CreateOrderItemInput {
  menuItemId: string;
  variantId?: string | null;
  quantity: number;
  expectedUnitPriceBdt?: number;
}

export interface CreateOrderInput {
  idempotencyKey: string;
  customerName: string;
  customerPhone: string;
  isSylhetCityCorp: boolean;
  sccWardNumber?: number | null;
  deliveryAddress: string;
  deliveryNotes?: string | null;
  items: CreateOrderItemInput[];
  expectedSubtotalBdt?: number;
  turnstileToken?: string;
  fbp?: string;
  fbc?: string;
}

export interface NormalizedOrderItemInput {
  menuItemId: string;
  variantId: string | null;
  quantity: number;
  expectedUnitPriceBdt: number | null;
}

export interface NormalizedCreateOrderInput {
  idempotencyKey: string;
  customerName: string;
  customerPhoneE164: string;
  customerPhoneDisplay: string;
  isSylhetCityCorp: boolean;
  sccWardNumber: number | null;
  deliveryAddress: string;
  deliveryNotes: string | null;
  items: NormalizedOrderItemInput[];
  expectedSubtotalBdt: number | null;
  turnstileToken: string | null;
  fbp: string | null;
  fbc: string | null;
}

export interface OrderItemDto {
  id: string;
  menuItemId: string | null;
  dishNameSnapshot: string;
  variantLabelSnapshot: string | null;
  unitPriceBdt: number;
  quantity: number;
  lineTotalBdt: number;
}

export interface OrderStatusEventDto {
  id: number;
  actorType: OrderActorType;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  note: string | null;
  createdAt: string;
}

export interface PublicOrderDto {
  orderCode: string;
  customerName: string;
  customerPhoneDisplay: string;
  isSylhetCityCorp: boolean;
  sccWardNumber: number | null;
  deliveryAddress: string;
  deliveryNotes: string | null;
  status: OrderStatus;
  cancelReason: string | null;
  subtotalBdt: number;
  deliveryFeeBdt: number;
  totalBdt: number;
  deliveryFeePendingCall: boolean;
  paymentMethod: "cod";
  paidAt: string | null;
  pendingExpiresAt: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
  events: OrderStatusEventDto[];
}

export interface SavedOrderRef {
  orderCode: string;
  phone: string;
  createdAt: string;
}

export interface PriceChangedItemDetail {
  menuItemId: string;
  variantId: string | null;
  name: string;
  variantLabel: string | null;
  expectedUnitPriceBdt: number | null;
  actualUnitPriceBdt: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORDER_CODE_REGEX = /^SE-[0-9A-HJKMNP-TV-Z]{6}$/;
export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function isValidOrderCode(code: string): boolean {
  return ORDER_CODE_REGEX.test(code.trim().toUpperCase());
}

export function normalizeOrderCode(code: string): string {
  return code.trim().toUpperCase();
}

export function computeDeliveryFee(
  subtotalBdt: number,
  isSylhetCityCorp: boolean,
  settings: Pick<StoreSettingsDto, "sccDeliveryFeeBdt" | "freeDeliveryMinBdt">,
): { deliveryFeeBdt: number; deliveryFeePendingCall: boolean } {
  if (!isSylhetCityCorp) {
    return { deliveryFeeBdt: 0, deliveryFeePendingCall: true };
  }
  if (
    settings.freeDeliveryMinBdt !== null &&
    subtotalBdt >= settings.freeDeliveryMinBdt
  ) {
    return { deliveryFeeBdt: 0, deliveryFeePendingCall: false };
  }
  return {
    deliveryFeeBdt: settings.sccDeliveryFeeBdt,
    deliveryFeePendingCall: false,
  };
}

export function canonicalOrderRequestString(input: NormalizedCreateOrderInput): string {
  return JSON.stringify({
    customerName: input.customerName,
    customerPhoneE164: input.customerPhoneE164,
    isSylhetCityCorp: input.isSylhetCityCorp,
    sccWardNumber: input.sccWardNumber,
    deliveryAddress: input.deliveryAddress,
    deliveryNotes: input.deliveryNotes,
    items: input.items.map((item) => ({
      menuItemId: item.menuItemId,
      variantId: item.variantId,
      quantity: item.quantity,
    })),
  });
}

export function validateCreateOrderInput(
  raw: unknown,
): { ok: true; data: NormalizedCreateOrderInput } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, message: "Invalid order payload" };
  }

  const body = raw as Record<string, unknown>;

  const idempotencyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (!UUID_REGEX.test(idempotencyKey)) {
    return { ok: false, message: "A valid idempotencyKey UUID is required" };
  }

  const customerName =
    typeof body.customerName === "string" ? body.customerName.trim() : "";
  if (customerName.length < 2 || customerName.length > 100) {
    return { ok: false, message: "Please enter your name (2–100 characters)" };
  }

  const parsedPhone =
    typeof body.customerPhone === "string" ? normalizeBdPhone(body.customerPhone) : null;
  if (!parsedPhone) {
    return {
      ok: false,
      message: "Please enter a valid Bangladesh mobile number (e.g. 017XXXXXXXX)",
    };
  }

  if (typeof body.isSylhetCityCorp !== "boolean") {
    return { ok: false, message: "Please select whether your address is inside Sylhet City Corporation" };
  }
  const isSylhetCityCorp = body.isSylhetCityCorp;

  let sccWardNumber: number | null = null;
  if (isSylhetCityCorp) {
    const wardVal =
      typeof body.sccWardNumber === "string" && body.sccWardNumber.trim() !== ""
        ? Number(body.sccWardNumber)
        : body.sccWardNumber;
    if (!isValidSccWard(wardVal)) {
      return { ok: false, message: "Please select a valid Sylhet City Corporation ward (1–42)" };
    }
    sccWardNumber = wardVal;
  } else if (body.sccWardNumber !== undefined && body.sccWardNumber !== null && body.sccWardNumber !== "") {
    return { ok: false, message: "Ward number must be omitted for addresses outside Sylhet City Corporation" };
  }

  const deliveryAddress =
    typeof body.deliveryAddress === "string" ? body.deliveryAddress.trim() : "";
  if (deliveryAddress.length < 5 || deliveryAddress.length > 300) {
    return { ok: false, message: "Please enter a delivery address (5–300 characters)" };
  }

  const deliveryNotesRaw =
    typeof body.deliveryNotes === "string" ? body.deliveryNotes.trim() : "";
  if (deliveryNotesRaw.length > 300) {
    return { ok: false, message: "Delivery notes must be 300 characters or fewer" };
  }

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 30) {
    return { ok: false, message: "Your dish list must contain between 1 and 30 items" };
  }

  const mergedItems = new Map<string, NormalizedOrderItemInput>();
  for (const entry of body.items) {
    if (!entry || typeof entry !== "object") {
      return { ok: false, message: "Invalid item in order" };
    }
    const item = entry as Record<string, unknown>;
    const menuItemId =
      typeof item.menuItemId === "string" ? item.menuItemId.trim() : "";
    if (!menuItemId || menuItemId.length > 100) {
      return { ok: false, message: "Invalid menu item ID" };
    }

    const variantId =
      typeof item.variantId === "string" && item.variantId.trim()
        ? item.variantId.trim()
        : null;

    const quantity = item.quantity;
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 25
    ) {
      return { ok: false, message: "Item quantity must be between 1 and 25" };
    }

    let expectedUnitPriceBdt: number | null = null;
    if (item.expectedUnitPriceBdt !== undefined && item.expectedUnitPriceBdt !== null) {
      if (
        typeof item.expectedUnitPriceBdt !== "number" ||
        !Number.isInteger(item.expectedUnitPriceBdt) ||
        item.expectedUnitPriceBdt < 0
      ) {
        return { ok: false, message: "Invalid expected item price" };
      }
      expectedUnitPriceBdt = item.expectedUnitPriceBdt;
    }

    const lineKey = `${menuItemId}::${variantId ?? ""}`;
    const existing = mergedItems.get(lineKey);
    if (existing) {
      const combined = existing.quantity + quantity;
      if (combined > 25) {
        return { ok: false, message: "Item quantity cannot exceed 25 per dish" };
      }
      existing.quantity = combined;
      if (expectedUnitPriceBdt !== null) {
        existing.expectedUnitPriceBdt = expectedUnitPriceBdt;
      }
    } else {
      mergedItems.set(lineKey, {
        menuItemId,
        variantId,
        quantity,
        expectedUnitPriceBdt,
      });
    }
  }

  let expectedSubtotalBdt: number | null = null;
  if (body.expectedSubtotalBdt !== undefined && body.expectedSubtotalBdt !== null) {
    if (
      typeof body.expectedSubtotalBdt !== "number" ||
      !Number.isInteger(body.expectedSubtotalBdt) ||
      body.expectedSubtotalBdt < 0
    ) {
      return { ok: false, message: "Invalid expected subtotal" };
    }
    expectedSubtotalBdt = body.expectedSubtotalBdt;
  }

  const turnstileToken =
    typeof body.turnstileToken === "string" && body.turnstileToken.trim()
      ? body.turnstileToken.trim().slice(0, 2048)
      : null;

  const fbp =
    typeof body.fbp === "string" && body.fbp.trim()
      ? body.fbp.trim().slice(0, 256)
      : null;
  const fbc =
    typeof body.fbc === "string" && body.fbc.trim()
      ? body.fbc.trim().slice(0, 256)
      : null;

  return {
    ok: true,
    data: {
      idempotencyKey,
      customerName,
      customerPhoneE164: parsedPhone.e164,
      customerPhoneDisplay: parsedPhone.display,
      isSylhetCityCorp,
      sccWardNumber,
      deliveryAddress,
      deliveryNotes: deliveryNotesRaw || null,
      items: [...mergedItems.values()],
      expectedSubtotalBdt,
      turnstileToken,
      fbp,
      fbc,
    },
  };
}
