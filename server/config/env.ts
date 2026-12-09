/**
 * Environment access. Values are read lazily so that `next build` works
 * without database credentials; a missing value fails at first use with the
 * variable name only (never its value).
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  }
  return value;
}

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value ? value : undefined;
}
