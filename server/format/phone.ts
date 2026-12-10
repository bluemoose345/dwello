/**
 * Phone numbers are kept as digits only (US, 10 digits) and shown as
 * 410.111.2232. Older values typed with punctuation still display this way.
 */

export const PHONE_DIGITS = 10;

/** Digits only, without a leading US country code 1. */
export function phoneDigits(value: string | null | undefined): string {
  let digits = (value ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits;
}

/** A typed or pasted value reduced to what a phone field accepts. */
export function phoneInput(value: string): string {
  return phoneDigits(value).slice(0, PHONE_DIGITS);
}

/** True for an empty value or exactly 10 digits. */
export function validPhone(value: string | null | undefined): boolean {
  const digits = phoneDigits(value);
  return digits.length === 0 || digits.length === PHONE_DIGITS;
}

/** 4101112232 → 410.111.2232; anything that isn't 7 or 10 digits is shown as stored. */
export function formatPhone(value: string | null | undefined): string {
  if (!value) return "";
  const digits = phoneDigits(value);
  if (digits.length === 10) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  if (digits.length === 7) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  return value;
}
