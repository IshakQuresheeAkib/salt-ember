export type StoreStatusMode = "auto" | "force_open" | "force_closed";

export type WeekdayKey = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";

export interface StoreHoursWindow {
  open: string; // HH:MM (24h Asia/Dhaka)
  close: string; // HH:MM (24h Asia/Dhaka)
  closed?: boolean;
}

export type StoreHoursSchedule = Record<WeekdayKey, StoreHoursWindow>;

export interface StoreSettingsDto {
  storeStatusMode: StoreStatusMode;
  closedMessage: string | null;
  storeHours: StoreHoursSchedule;
  sccDeliveryFeeBdt: number;
  freeDeliveryMinBdt: number | null;
  minOrderBdt: number;
}

export interface MenuVariantDto {
  id: string;
  label: string;
  priceBdt: number;
  isDefault: boolean;
  isAvailable: boolean;
  sortOrder: number;
}

export interface MenuItemDto {
  id: string;
  categoryId: string;
  slug: string;
  name: string;
  description: string | null;
  portion: string | null;
  basePriceBdt: number;
  imageUrl: string | null;
  isPopular: boolean;
  isSpicy: boolean;
  isAvailable: boolean;
  sortOrder: number;
  variants: MenuVariantDto[];
}

export interface MenuCategoryDto {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  description: string;
  pageReference: string;
  sortOrder: number;
  isActive: boolean;
}

export interface StoreOpenState {
  isOpen: boolean;
  reason: "force_open" | "force_closed" | "open_hours" | "closed_hours";
  message: string | null;
}

export interface MenuResponseDto {
  categories: MenuCategoryDto[];
  items: MenuItemDto[];
  settings: StoreSettingsDto;
  store: StoreOpenState;
}

export const DEFAULT_STORE_HOURS: StoreHoursSchedule = {
  sat: { open: "11:00", close: "23:00" },
  sun: { open: "11:00", close: "23:00" },
  mon: { open: "11:00", close: "23:00" },
  tue: { open: "11:00", close: "23:00" },
  wed: { open: "11:00", close: "23:00" },
  thu: { open: "11:00", close: "23:00" },
  fri: { open: "14:00", close: "23:00" },
};

export const DEFAULT_STORE_SETTINGS: StoreSettingsDto = {
  storeStatusMode: "auto",
  closedMessage: null,
  storeHours: DEFAULT_STORE_HOURS,
  sccDeliveryFeeBdt: 60,
  freeDeliveryMinBdt: null,
  minOrderBdt: 0,
};

const DHAKA_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Dhaka",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const WEEKDAY_ORDER: readonly WeekdayKey[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function getDhakaClock(now: Date = new Date()): { weekday: WeekdayKey; minutes: number } {
  const parts = DHAKA_FORMATTER.formatToParts(now);
  const weekdayRaw = parts.find((p) => p.type === "weekday")?.value.toLowerCase().slice(0, 3);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return {
    weekday: (weekdayRaw as WeekdayKey) ?? "sun",
    minutes: (hour % 24) * 60 + minute,
  };
}

export function isStoreOpenNow(
  settings: Pick<StoreSettingsDto, "storeStatusMode" | "closedMessage" | "storeHours">,
  now: Date = new Date(),
): StoreOpenState {
  if (settings.storeStatusMode === "force_open") {
    return { isOpen: true, reason: "force_open", message: null };
  }
  if (settings.storeStatusMode === "force_closed") {
    return {
      isOpen: false,
      reason: "force_closed",
      message: settings.closedMessage || "Salt & Ember is temporarily closed for orders.",
    };
  }

  const { weekday, minutes } = getDhakaClock(now);
  const prevWeekday =
    WEEKDAY_ORDER[(WEEKDAY_ORDER.indexOf(weekday) + 6) % WEEKDAY_ORDER.length];
  const prevWindow = settings.storeHours[prevWeekday];
  if (prevWindow && !prevWindow.closed) {
    const prevOpen = parseHHMM(prevWindow.open);
    const prevClose = parseHHMM(prevWindow.close);
    if (prevClose <= prevOpen && prevClose > 0 && minutes < prevClose) {
      return { isOpen: true, reason: "open_hours", message: null };
    }
  }

  const window = settings.storeHours[weekday];
  if (!window || window.closed) {
    return {
      isOpen: false,
      reason: "closed_hours",
      message: "We are closed today.",
    };
  }

  const openMin = parseHHMM(window.open);
  const rawCloseMin = parseHHMM(window.close);
  const isOpen =
    rawCloseMin > openMin
      ? minutes >= openMin && minutes < rawCloseMin
      : minutes >= openMin;

  return isOpen
    ? { isOpen: true, reason: "open_hours", message: null }
    : {
        isOpen: false,
        reason: "closed_hours",
        message: `We accept online orders between ${window.open} and ${window.close} (Bangladesh time).`,
      };
}

export function formatMenuItemPrice(item: Pick<MenuItemDto, "basePriceBdt" | "variants">): string {
  const available = item.variants.filter((v) => v.isAvailable);
  const pool = available.length > 0 ? available : item.variants;
  if (pool.length >= 2) {
    const sorted = [...pool].sort((a, b) => a.sortOrder - b.sortOrder);
    return `${sorted.map((v) => v.priceBdt).join(" / ")} TK`;
  }
  if (pool.length === 1) {
    return `${pool[0].priceBdt} TK`;
  }
  return `${item.basePriceBdt} TK`;
}

export const STORE_STATUS_MODES: readonly StoreStatusMode[] = [
  "auto",
  "force_open",
  "force_closed",
];

export const WEEKDAY_KEYS: readonly WeekdayKey[] = [
  "sat",
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
];

export interface AdminMenuResponseDto {
  categories: MenuCategoryDto[];
  items: MenuItemDto[];
}

export interface AdminSettingsResponseDto {
  settings: StoreSettingsDto;
  store: StoreOpenState;
  telegramConfigured: boolean;
}

export interface CloudinaryUploadSignatureDto {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  uploadUrl: string;
}

export interface CategoryWriteInput {
  id?: string;
  slug: string;
  name: string;
  shortName: string | null;
  description: string;
  pageReference: string;
  sortOrder: number;
  isActive: boolean;
}

export interface DishWriteInput {
  id?: string;
  categoryId: string;
  slug: string;
  name: string;
  description: string | null;
  portion: string | null;
  basePriceBdt: number;
  imageUrl: string | null;
  isPopular: boolean;
  isSpicy: boolean;
  isAvailable: boolean;
  sortOrder: number;
}

export interface VariantWriteInput {
  id?: string;
  label: string;
  priceBdt: number;
  isDefault: boolean;
  isAvailable: boolean;
  sortOrder: number;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; message: string };

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_BDT = 1_000_000;
const MAX_SORT_ORDER = 100_000;

export function slugifyMenuText(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function asNonNegInt(value: unknown, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    return null;
  }
  return value;
}

export function normalizeImageUrl(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "INVALID_IMAGE_URL", message: "Image URL must be a string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 500) {
    return { ok: false, error: "INVALID_IMAGE_URL", message: "Image URL is too long." };
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return { ok: true, value: trimmed };
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return { ok: true, value: url.toString() };
    }
  } catch {
    // fall through
  }
  return {
    ok: false,
    error: "INVALID_IMAGE_URL",
    message: "Image URL must be an http(s) URL or a local / path.",
  };
}

export function validateCategoryCreateInput(raw: unknown): ValidationResult<CategoryWriteInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "INVALID_INPUT", message: "Request body must be an object." };
  }
  const b = raw as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 80) {
    return { ok: false, error: "INVALID_NAME", message: "Category name must be 1–80 characters." };
  }

  const slugSource = typeof b.slug === "string" && b.slug.trim() ? b.slug.trim() : name;
  const slug = slugifyMenuText(slugSource);
  if (!slug) {
    return { ok: false, error: "INVALID_SLUG", message: "Category slug must contain letters or numbers." };
  }

  const shortName =
    typeof b.shortName === "string" && b.shortName.trim()
      ? b.shortName.trim().slice(0, 40)
      : null;
  const description =
    typeof b.description === "string" ? b.description.trim().slice(0, 300) : "";
  const pageReference =
    typeof b.pageReference === "string" ? b.pageReference.trim().slice(0, 60) : "";
  const sortOrder = b.sortOrder === undefined ? 0 : asNonNegInt(b.sortOrder, MAX_SORT_ORDER);
  if (sortOrder === null) {
    return { ok: false, error: "INVALID_SORT_ORDER", message: "Sort order must be a non-negative integer." };
  }
  const isActive = b.isActive === undefined ? true : Boolean(b.isActive);

  return {
    ok: true,
    value: {
      id: slug,
      slug,
      name,
      shortName,
      description,
      pageReference,
      sortOrder,
      isActive,
    },
  };
}

export function validateCategoryPatchInput(
  raw: unknown,
): ValidationResult<Partial<Omit<CategoryWriteInput, "id">>> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "INVALID_INPUT", message: "Request body must be an object." };
  }
  const b = raw as Record<string, unknown>;
  const patch: Partial<Omit<CategoryWriteInput, "id">> = {};

  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (name.length < 1 || name.length > 80) {
      return { ok: false, error: "INVALID_NAME", message: "Category name must be 1–80 characters." };
    }
    patch.name = name;
  }
  if (b.slug !== undefined) {
    const slug = typeof b.slug === "string" ? slugifyMenuText(b.slug) : "";
    if (!slug) {
      return { ok: false, error: "INVALID_SLUG", message: "Category slug must contain letters or numbers." };
    }
    patch.slug = slug;
  }
  if (b.shortName !== undefined) {
    if (b.shortName === null || (typeof b.shortName === "string" && !b.shortName.trim())) {
      patch.shortName = null;
    } else if (typeof b.shortName === "string") {
      patch.shortName = b.shortName.trim().slice(0, 40);
    } else {
      return { ok: false, error: "INVALID_SHORT_NAME", message: "Short name must be a string." };
    }
  }
  if (b.description !== undefined) {
    if (typeof b.description !== "string") {
      return { ok: false, error: "INVALID_DESCRIPTION", message: "Description must be a string." };
    }
    patch.description = b.description.trim().slice(0, 300);
  }
  if (b.pageReference !== undefined) {
    if (typeof b.pageReference !== "string") {
      return { ok: false, error: "INVALID_PAGE_REF", message: "Page reference must be a string." };
    }
    patch.pageReference = b.pageReference.trim().slice(0, 60);
  }
  if (b.sortOrder !== undefined) {
    const sortOrder = asNonNegInt(b.sortOrder, MAX_SORT_ORDER);
    if (sortOrder === null) {
      return { ok: false, error: "INVALID_SORT_ORDER", message: "Sort order must be a non-negative integer." };
    }
    patch.sortOrder = sortOrder;
  }
  if (b.isActive !== undefined) {
    if (typeof b.isActive !== "boolean") {
      return { ok: false, error: "INVALID_IS_ACTIVE", message: "isActive must be a boolean." };
    }
    patch.isActive = b.isActive;
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "EMPTY_PATCH", message: "At least one field must be provided." };
  }
  return { ok: true, value: patch };
}

export function validateDishCreateInput(raw: unknown): ValidationResult<DishWriteInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "INVALID_INPUT", message: "Request body must be an object." };
  }
  const b = raw as Record<string, unknown>;
  const categoryId = typeof b.categoryId === "string" ? b.categoryId.trim() : "";
  if (!categoryId || categoryId.length > 80) {
    return { ok: false, error: "INVALID_CATEGORY", message: "Category is required." };
  }
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 120) {
    return { ok: false, error: "INVALID_NAME", message: "Dish name must be 1–120 characters." };
  }

  const slugSource = typeof b.slug === "string" && b.slug.trim() ? b.slug.trim() : name;
  const slug = slugifyMenuText(slugSource);
  if (!slug) {
    return { ok: false, error: "INVALID_SLUG", message: "Dish slug must contain letters or numbers." };
  }

  const basePriceBdt = asNonNegInt(b.basePriceBdt, MAX_BDT);
  if (basePriceBdt === null) {
    return { ok: false, error: "INVALID_PRICE", message: "Base price must be a non-negative integer (BDT)." };
  }

  const imageCheck = normalizeImageUrl(b.imageUrl);
  if (!imageCheck.ok) return imageCheck;

  const description =
    typeof b.description === "string" && b.description.trim()
      ? b.description.trim().slice(0, 500)
      : null;
  const portion =
    typeof b.portion === "string" && b.portion.trim()
      ? b.portion.trim().slice(0, 60)
      : null;
  const sortOrder = b.sortOrder === undefined ? 0 : asNonNegInt(b.sortOrder, MAX_SORT_ORDER);
  if (sortOrder === null) {
    return { ok: false, error: "INVALID_SORT_ORDER", message: "Sort order must be a non-negative integer." };
  }

  return {
    ok: true,
    value: {
      categoryId,
      slug,
      name,
      description,
      portion,
      basePriceBdt,
      imageUrl: imageCheck.value,
      isPopular: Boolean(b.isPopular),
      isSpicy: Boolean(b.isSpicy),
      isAvailable: b.isAvailable === undefined ? true : Boolean(b.isAvailable),
      sortOrder,
    },
  };
}

export function validateDishPatchInput(
  raw: unknown,
): ValidationResult<Partial<Omit<DishWriteInput, "id">>> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "INVALID_INPUT", message: "Request body must be an object." };
  }
  const b = raw as Record<string, unknown>;
  const patch: Partial<Omit<DishWriteInput, "id">> = {};

  if (b.categoryId !== undefined) {
    const categoryId = typeof b.categoryId === "string" ? b.categoryId.trim() : "";
    if (!categoryId || categoryId.length > 80) {
      return { ok: false, error: "INVALID_CATEGORY", message: "Category is required." };
    }
    patch.categoryId = categoryId;
  }
  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (name.length < 1 || name.length > 120) {
      return { ok: false, error: "INVALID_NAME", message: "Dish name must be 1–120 characters." };
    }
    patch.name = name;
  }
  if (b.slug !== undefined) {
    const slug = typeof b.slug === "string" ? slugifyMenuText(b.slug) : "";
    if (!slug) {
      return { ok: false, error: "INVALID_SLUG", message: "Dish slug must contain letters or numbers." };
    }
    patch.slug = slug;
  }
  if (b.description !== undefined) {
    if (b.description === null || (typeof b.description === "string" && !b.description.trim())) {
      patch.description = null;
    } else if (typeof b.description === "string") {
      patch.description = b.description.trim().slice(0, 500);
    } else {
      return { ok: false, error: "INVALID_DESCRIPTION", message: "Description must be a string." };
    }
  }
  if (b.portion !== undefined) {
    if (b.portion === null || (typeof b.portion === "string" && !b.portion.trim())) {
      patch.portion = null;
    } else if (typeof b.portion === "string") {
      patch.portion = b.portion.trim().slice(0, 60);
    } else {
      return { ok: false, error: "INVALID_PORTION", message: "Portion must be a string." };
    }
  }
  if (b.basePriceBdt !== undefined) {
    const basePriceBdt = asNonNegInt(b.basePriceBdt, MAX_BDT);
    if (basePriceBdt === null) {
      return { ok: false, error: "INVALID_PRICE", message: "Base price must be a non-negative integer (BDT)." };
    }
    patch.basePriceBdt = basePriceBdt;
  }
  if (b.imageUrl !== undefined) {
    const imageCheck = normalizeImageUrl(b.imageUrl);
    if (!imageCheck.ok) return imageCheck;
    patch.imageUrl = imageCheck.value;
  }
  if (b.isPopular !== undefined) {
    if (typeof b.isPopular !== "boolean") {
      return { ok: false, error: "INVALID_IS_POPULAR", message: "isPopular must be a boolean." };
    }
    patch.isPopular = b.isPopular;
  }
  if (b.isSpicy !== undefined) {
    if (typeof b.isSpicy !== "boolean") {
      return { ok: false, error: "INVALID_IS_SPICY", message: "isSpicy must be a boolean." };
    }
    patch.isSpicy = b.isSpicy;
  }
  if (b.isAvailable !== undefined) {
    if (typeof b.isAvailable !== "boolean") {
      return { ok: false, error: "INVALID_IS_AVAILABLE", message: "isAvailable must be a boolean." };
    }
    patch.isAvailable = b.isAvailable;
  }
  if (b.sortOrder !== undefined) {
    const sortOrder = asNonNegInt(b.sortOrder, MAX_SORT_ORDER);
    if (sortOrder === null) {
      return { ok: false, error: "INVALID_SORT_ORDER", message: "Sort order must be a non-negative integer." };
    }
    patch.sortOrder = sortOrder;
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "EMPTY_PATCH", message: "At least one field must be provided." };
  }
  return { ok: true, value: patch };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateVariantsInput(raw: unknown): ValidationResult<VariantWriteInput[]> {
  const list =
    Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).variants)
        ? ((raw as Record<string, unknown>).variants as unknown[])
        : null;

  if (!list) {
    return { ok: false, error: "INVALID_VARIANTS", message: "variants must be an array." };
  }
  if (list.length > 12) {
    return { ok: false, error: "TOO_MANY_VARIANTS", message: "A dish can have at most 12 variants." };
  }

  const seenLabels = new Set<string>();
  const normalized: VariantWriteInput[] = [];

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== "object") {
      return { ok: false, error: "INVALID_VARIANT", message: `Variant #${i + 1} must be an object.` };
    }
    const v = entry as Record<string, unknown>;
    const label = typeof v.label === "string" ? v.label.trim() : "";
    if (label.length < 1 || label.length > 40) {
      return {
        ok: false,
        error: "INVALID_VARIANT_LABEL",
        message: `Variant #${i + 1} label must be 1–40 characters.`,
      };
    }
    const labelKey = label.toLowerCase();
    if (seenLabels.has(labelKey)) {
      return {
        ok: false,
        error: "DUPLICATE_VARIANT_LABEL",
        message: `Duplicate variant label "${label}".`,
      };
    }
    seenLabels.add(labelKey);

    const priceBdt = asNonNegInt(v.priceBdt, MAX_BDT);
    if (priceBdt === null) {
      return {
        ok: false,
        error: "INVALID_VARIANT_PRICE",
        message: `Variant "${label}" price must be a non-negative integer (BDT).`,
      };
    }

    const sortOrder =
      v.sortOrder === undefined ? i : asNonNegInt(v.sortOrder, MAX_SORT_ORDER);
    if (sortOrder === null) {
      return {
        ok: false,
        error: "INVALID_SORT_ORDER",
        message: `Variant "${label}" sort order must be a non-negative integer.`,
      };
    }

    const id =
      typeof v.id === "string" && UUID_RE.test(v.id.trim()) ? v.id.trim() : undefined;

    normalized.push({
      ...(id ? { id } : {}),
      label,
      priceBdt,
      isDefault: Boolean(v.isDefault),
      isAvailable: v.isAvailable === undefined ? true : Boolean(v.isAvailable),
      sortOrder,
    });
  }

  if (normalized.length > 0) {
    const defaultCount = normalized.filter((v) => v.isDefault).length;
    if (defaultCount !== 1) {
      return {
        ok: false,
        error: "INVALID_DEFAULT_VARIANT",
        message: "Exactly one variant must be marked as default.",
      };
    }
  }

  return { ok: true, value: normalized };
}

export function validateStoreSettingsInput(raw: unknown): ValidationResult<StoreSettingsDto> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "INVALID_INPUT", message: "Request body must be an object." };
  }
  const b = raw as Record<string, unknown>;

  if (
    typeof b.storeStatusMode !== "string" ||
    !STORE_STATUS_MODES.includes(b.storeStatusMode as StoreStatusMode)
  ) {
    return {
      ok: false,
      error: "INVALID_STORE_MODE",
      message: "storeStatusMode must be auto, force_open, or force_closed.",
    };
  }

  let closedMessage: string | null = null;
  if (b.closedMessage !== undefined && b.closedMessage !== null) {
    if (typeof b.closedMessage !== "string") {
      return { ok: false, error: "INVALID_CLOSED_MESSAGE", message: "closedMessage must be a string." };
    }
    const trimmed = b.closedMessage.trim();
    closedMessage = trimmed ? trimmed.slice(0, 240) : null;
  }

  if (!b.storeHours || typeof b.storeHours !== "object") {
    return { ok: false, error: "INVALID_STORE_HOURS", message: "storeHours is required." };
  }
  const rawHours = b.storeHours as Record<string, unknown>;
  const storeHours = {} as StoreHoursSchedule;
  for (const day of WEEKDAY_KEYS) {
    const entry = rawHours[day];
    if (!entry || typeof entry !== "object") {
      return { ok: false, error: "INVALID_STORE_HOURS", message: `Missing store hours for ${day}.` };
    }
    const w = entry as Record<string, unknown>;
    const open = typeof w.open === "string" ? w.open.trim() : "";
    const close = typeof w.close === "string" ? w.close.trim() : "";
    const closed = Boolean(w.closed);
    if (!HHMM_RE.test(open) || !HHMM_RE.test(close)) {
      return {
        ok: false,
        error: "INVALID_STORE_HOURS",
        message: `Invalid HH:MM time for ${day}.`,
      };
    }
    if (!closed && open === close) {
      return {
        ok: false,
        error: "INVALID_STORE_HOURS",
        message: `Open and close times cannot be identical for ${day}.`,
      };
    }
    storeHours[day] = closed ? { open, close, closed: true } : { open, close };
  }

  const sccDeliveryFeeBdt = asNonNegInt(b.sccDeliveryFeeBdt, MAX_BDT);
  if (sccDeliveryFeeBdt === null) {
    return {
      ok: false,
      error: "INVALID_DELIVERY_FEE",
      message: "SCC delivery fee must be a non-negative integer (BDT).",
    };
  }

  let freeDeliveryMinBdt: number | null = null;
  if (b.freeDeliveryMinBdt !== undefined && b.freeDeliveryMinBdt !== null) {
    const parsed = asNonNegInt(b.freeDeliveryMinBdt, MAX_BDT);
    if (parsed === null) {
      return {
        ok: false,
        error: "INVALID_FREE_DELIVERY_MIN",
        message: "Free delivery minimum must be null or a non-negative integer (BDT).",
      };
    }
    freeDeliveryMinBdt = parsed;
  }

  const minOrderBdt = asNonNegInt(b.minOrderBdt, MAX_BDT);
  if (minOrderBdt === null) {
    return {
      ok: false,
      error: "INVALID_MIN_ORDER",
      message: "Minimum order must be a non-negative integer (BDT).",
    };
  }

  return {
    ok: true,
    value: {
      storeStatusMode: b.storeStatusMode as StoreStatusMode,
      closedMessage,
      storeHours,
      sccDeliveryFeeBdt,
      freeDeliveryMinBdt,
      minOrderBdt,
    },
  };
}
