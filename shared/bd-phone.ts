const BENGALI_DIGITS: Record<string, string> = {
  "০": "0",
  "১": "1",
  "২": "2",
  "৩": "3",
  "৪": "4",
  "৫": "5",
  "৬": "6",
  "৭": "7",
  "৮": "8",
  "৯": "9",
};

const BD_MOBILE_LOCAL_RE = /^01[3-9]\d{8}$/;

export interface NormalizedBdPhone {
  e164: string;
  display: string;
}

export function normalizeBdPhone(raw: string): NormalizedBdPhone | null {
  if (!raw) return null;
  const ascii = raw.replace(/[০-৯]/g, (d) => BENGALI_DIGITS[d]);
  let digits = ascii.replace(/\D/g, "");

  if (digits.startsWith("880") && digits.length === 13) {
    digits = digits.slice(2);
  }
  if (!BD_MOBILE_LOCAL_RE.test(digits)) return null;

  return {
    e164: `+88${digits}`,
    display: digits,
  };
}
