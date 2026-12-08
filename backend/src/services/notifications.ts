import { sendMetaServerEvent } from "../../../shared/meta-capi-core.ts";
import type { PublicOrderDto } from "../../../shared/orders.ts";

export type AlertOutcome = { ok: true } | { ok: false; error: string };

export interface TurnstileOptions {
  secretKey?: string;
  fetchImpl?: typeof fetch;
}

export async function verifyTurnstileToken(
  token: string | null,
  remoteIp: string | undefined,
  options: TurnstileOptions = {},
): Promise<boolean> {
  const secretKey = (options.secretKey ?? process.env.TURNSTILE_SECRET_KEY ?? "").trim();
  if (!secretKey) {
    if (
      process.env.NODE_ENV !== "production" ||
      process.env.TURNSTILE_DISABLED === "true"
    ) {
      return true;
    }
    console.error("[turnstile] TURNSTILE_SECRET_KEY missing in production; rejecting order");
    return false;
  }

  if (!token) return false;

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token,
      ...(remoteIp ? { remoteip: remoteIp } : {}),
    });
    const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as { success?: boolean } | null;
    return data?.success === true;
  } catch (err) {
    console.error("[turnstile] verification error:", err);
    return false;
  }
}

export interface TelegramOrderSummary {
  orderCode: string;
  customerName: string;
  customerPhoneDisplay: string;
  isSylhetCityCorp: boolean;
  sccWardNumber: number | null;
  deliveryAddress: string;
  deliveryNotes: string | null;
  subtotalBdt: number;
  deliveryFeeBdt: number;
  totalBdt: number;
  deliveryFeePendingCall: boolean;
  items: Array<{
    dishNameSnapshot: string;
    variantLabelSnapshot: string | null;
    quantity: number;
    lineTotalBdt: number;
  }>;
}

export interface TelegramAlertOptions {
  botToken?: string;
  chatId?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function formatTelegramMessage(order: TelegramOrderSummary): string {
  const zone = order.isSylhetCityCorp
    ? `Sylhet City Corp — Ward ${order.sccWardNumber}`
    : "Outside Sylhet City Corp (confirm delivery fee by phone)";

  const itemLines = order.items.map((item) => {
    const label = item.variantLabelSnapshot
      ? `${item.dishNameSnapshot} (${item.variantLabelSnapshot})`
      : item.dishNameSnapshot;
    return `• ${item.quantity}× ${label} — ৳${item.lineTotalBdt}`;
  });

  const feeLine = order.deliveryFeePendingCall
    ? "Delivery: Confirm by phone"
    : order.deliveryFeeBdt === 0
      ? "Delivery: Free"
      : `Delivery: ৳${order.deliveryFeeBdt}`;

  const lines = [
    `🔥 NEW COD ORDER ${order.orderCode}`,
    `Customer: ${order.customerName}`,
    `Phone: ${order.customerPhoneDisplay}`,
    `Area: ${zone}`,
    `Address: ${order.deliveryAddress}`,
    ...(order.deliveryNotes ? [`Notes: ${order.deliveryNotes}`] : []),
    "",
    ...itemLines,
    "",
    `Subtotal: ৳${order.subtotalBdt}`,
    feeLine,
    `Total (COD): ৳${order.totalBdt}${order.deliveryFeePendingCall ? " + delivery" : ""}`,
  ];

  return lines.join("\n").slice(0, 4096);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendTelegramOrderAlert(
  order: TelegramOrderSummary,
  options: TelegramAlertOptions = {},
): Promise<AlertOutcome> {
  const botToken = (options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (options.chatId ?? process.env.TELEGRAM_CHAT_ID ?? "").trim();
  if (!botToken || !chatId) {
    return { ok: false, error: "TELEGRAM_NOT_CONFIGURED" };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxRetries = options.maxRetries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 400;
  const text = formatTelegramMessage(order);
  let lastError = "UNKNOWN_ERROR";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        return { ok: true };
      }
      lastError = `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        return { ok: false, error: lastError };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (attempt < maxRetries) {
      await sleep(retryDelayMs * (attempt + 1));
    }
  }

  return { ok: false, error: lastError.slice(0, 240) };
}

export async function sendMetaOrderPlacedEvent(
  order: PublicOrderDto,
  context: {
    phoneE164: string;
    fbp: string | null;
    fbc: string | null;
    clientIp: string | undefined;
    userAgent: string;
    eventSourceUrl: string;
  },
): Promise<void> {
  const [firstName, ...rest] = order.customerName.trim().split(/\s+/);
  const lastName = rest.length > 0 ? rest.join(" ") : undefined;
  const numItems = order.items.reduce((sum, item) => sum + item.quantity, 0);

  await sendMetaServerEvent({
    eventName: "OrderPlaced",
    eventId: `order_${order.orderCode}`,
    eventSourceUrl: context.eventSourceUrl,
    clientUserAgent: context.userAgent,
    clientIp: context.clientIp,
    phone: context.phoneE164,
    firstName,
    lastName,
    fbp: context.fbp ?? undefined,
    fbc: context.fbc ?? undefined,
    customData: {
      currency: "BDT",
      value: order.totalBdt,
      order_id: order.orderCode,
      num_items: numItems,
      content_type: "product",
    },
  });
}

export interface MetaEventContext {
  phoneE164: string;
  fbp: string | null;
  fbc: string | null;
  clientIp: string | undefined;
  userAgent: string;
  eventSourceUrl: string;
}

export async function sendMetaPurchaseEvent(
  order: PublicOrderDto,
  context: MetaEventContext,
): Promise<void> {
  const [firstName, ...rest] = order.customerName.trim().split(/\s+/);
  const lastName = rest.length > 0 ? rest.join(" ") : undefined;
  const numItems = order.items.reduce((sum, item) => sum + item.quantity, 0);

  await sendMetaServerEvent({
    eventName: "Purchase",
    eventId: `purchase_${order.orderCode}`,
    eventSourceUrl: context.eventSourceUrl,
    clientUserAgent: context.userAgent,
    clientIp: context.clientIp,
    phone: context.phoneE164,
    firstName,
    lastName,
    fbp: context.fbp ?? undefined,
    fbc: context.fbc ?? undefined,
    customData: {
      currency: "BDT",
      value: order.totalBdt,
      order_id: order.orderCode,
      num_items: numItems,
      content_type: "product",
    },
  });
}
