/**
 * Money as whole cents (spec 6: exact decimal arithmetic). Amounts arrive as
 * text from forms and leave as numeric strings for Postgres, so nothing
 * passes through floating point. Limits match numeric(12,2).
 */

export const MAX_CENTS = 99_999_999_999; // 999,999,999.99

/** Parses "1,250", "$1,250.5" or "1250.50" into cents. Empty is 0; anything else is null. */
export function parseCents(input: string | null | undefined): number | null {
  const cleaned = (input ?? "").replace(/[\s,$]/g, "");
  if (cleaned === "") return 0;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents <= MAX_CENTS ? cents : null;
}

/** Cents as a numeric literal for Postgres, e.g. 125050 → "1250.50". */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error("Invalid cents");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** A numeric string from Postgres ("1250.50", "12", "-3.5") as cents. */
export function decimalToCents(value: string | number): number {
  const text = String(value).trim();
  const match = /^(-)?(\d+)(?:\.(\d{1,2})\d*)?$/.exec(text);
  if (!match) throw new Error(`Invalid amount ${text}`);
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

/** Display form in the organization's currency, e.g. "$1,250.50". */
export function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

/** Plain form for an input box, e.g. "1250.50" (empty for zero). */
export function moneyInput(cents: number): string {
  return cents === 0 ? "" : centsToDecimal(cents);
}

/** Parses a quantity such as "2", "1.5" or "0.25" into hundredths (numeric(10,2)). Zero, empty or anything else is null. */
export function parseQuantity(input: string | null | undefined): number | null {
  const cleaned = (input ?? "").replace(/[\s,]/g, "");
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const hundredths = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return hundredths > 0 ? hundredths : null;
}

/** Quantity (hundredths) × unit price (cents), rounded half up to whole cents, as Postgres round(numeric, 2) does. */
export function lineAmount(quantityHundredths: number, unitCents: number): number {
  const product = BigInt(quantityHundredths) * BigInt(unitCents);
  return Number((product + BigInt(50)) / BigInt(100));
}

/** A quantity in hundredths for display, e.g. 150 → "1.5", 200 → "2". */
export function formatQuantity(hundredths: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(hundredths / 100);
}
