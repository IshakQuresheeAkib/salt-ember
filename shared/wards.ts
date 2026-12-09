export const SCC_WARD_MIN = 1;
export const SCC_WARD_MAX = 42;

export const SCC_WARDS: readonly number[] = Array.from(
  { length: SCC_WARD_MAX - SCC_WARD_MIN + 1 },
  (_, i) => i + SCC_WARD_MIN,
);

export function isValidSccWard(ward: unknown): ward is number {
  return Number.isInteger(ward) && (ward as number) >= SCC_WARD_MIN && (ward as number) <= SCC_WARD_MAX;
}
