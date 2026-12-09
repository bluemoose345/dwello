/**
 * Password rules (spec 12.3): long passphrases, no composition rules or
 * forced rotation, and nothing that blocks password managers. Supabase Auth
 * hashes with bcrypt, which only reads the first 72 bytes, so longer
 * passwords are refused instead of being silently truncated.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_BYTES = 72;

export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters. A few unrelated words make a strong, memorable password.`;
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return `Use at most ${PASSWORD_MAX_BYTES} characters.`;
  }
  if (/^(.)\1*$/u.test(password)) return "Don't repeat a single character.";
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) {
    return "Don't use your email address as your password.";
  }
  return null;
}
