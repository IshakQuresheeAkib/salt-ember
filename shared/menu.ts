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
