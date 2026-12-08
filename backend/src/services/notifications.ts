import { createHash } from "node:crypto";
import type { CloudinaryUploadSignatureDto } from "../../../shared/menu.ts";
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

export function isTelegramConfigured(
  options: Pick<TelegramAlertOptions, "botToken" | "chatId"> = {},
): boolean {
  const botToken = (options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (options.chatId ?? process.env.TELEGRAM_CHAT_ID ?? "").trim();
  return Boolean(botToken && chatId);
}

async function sendTelegramText(
  text: string,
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
  let lastError = "UNKNOWN_ERROR";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: text.slice(0, 4096),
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

export async function sendTelegramOrderAlert(
  order: TelegramOrderSummary,
  options: TelegramAlertOptions = {},
): Promise<AlertOutcome> {
  return sendTelegramText(formatTelegramMessage(order), options);
}

export async function sendTelegramTestMessage(
  options: TelegramAlertOptions & { adminName?: string; now?: Date } = {},
): Promise<AlertOutcome> {
  const at = options.now ?? new Date();
  const dhakaTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    dateStyle: "medium",
    timeStyle: "medium",
    hour12: true,
  }).format(at);
  const by = options.adminName ? `Triggered by ${options.adminName}` : "Triggered from Admin Settings";
  const text = `✅ Salt & Ember Telegram Test\n${by}\nTime: ${dhakaTime} (Bangladesh time)`;
  return sendTelegramText(text, { ...options, maxRetries: options.maxRetries ?? 1 });
}

export interface RevalidateMenuOptions {
  webOrigin?: string;
  secret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function triggerMenuRevalidation(
  options: RevalidateMenuOptions = {},
): Promise<AlertOutcome> {
  const webOrigin = (
    options.webOrigin ??
    process.env.INTERNAL_WEB_ORIGIN ??
    "http://127.0.0.1:3000"
  ).trim();
  const secret = (options.secret ?? process.env.REVALIDATE_SECRET ?? "").trim();

  if (!webOrigin || !secret) {
    return { ok: false, error: "REVALIDATE_NOT_CONFIGURED" };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 2500;
  try {
    const res = await fetchImpl(`${webOrigin.replace(/\/+$/, "")}/internal/revalidate`, {
      method: "POST",
      headers: { "x-revalidate-secret": secret },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 240),
    };
  }
}

export function signCloudinaryParams(
  params: Record<string, string | number | undefined>,
  apiSecret: string,
): string {
  const serialized = Object.entries(params)
    .filter(([, value]) => value !== undefined && String(value).length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  return createHash("sha1")
    .update(`${serialized}${apiSecret}`)
    .digest("hex");
}

export interface CloudinarySignOptions {
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
  folder?: string;
  now?: Date;
}

export function createCloudinaryUploadSignature(
  options: CloudinarySignOptions = {},
): { ok: true; value: CloudinaryUploadSignatureDto } | { ok: false; error: string } {
  const cloudName = (
    options.cloudName ??
    process.env.CLOUDINARY_CLOUD_NAME ??
    process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ??
    ""
  ).trim();
  const apiKey = (options.apiKey ?? process.env.CLOUDINARY_API_KEY ?? "").trim();
  const apiSecret = (options.apiSecret ?? process.env.CLOUDINARY_API_SECRET ?? "").trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return { ok: false, error: "CLOUDINARY_NOT_CONFIGURED" };
  }

  const rawFolder = (
    options.folder ??
    process.env.CLOUDINARY_UPLOAD_FOLDER ??
    "salt-ember"
  )
    .trim()
    .replace(/^\/+|\/+$/g, "");
  const safeFolder =
    rawFolder && !rawFolder.includes("..") && /^[a-zA-Z0-9/_-]+$/.test(rawFolder)
      ? rawFolder
      : "salt-ember";

  const timestamp = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const signature = signCloudinaryParams({ folder: safeFolder, timestamp }, apiSecret);

  return {
    ok: true,
    value: {
      cloudName,
      apiKey,
      timestamp,
      signature,
      folder: safeFolder,
      uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    },
  };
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
