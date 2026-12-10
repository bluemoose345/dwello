# Resend (email for people without Google)

Gmail is used whenever the person has connected Google. Otherwise Dwello sends
through Resend from one shared address (`EMAIL_FROM`), shown as
"<Their Name> via Dwellorz", with replies going to the person's sign-in email.
Sending stays the same as with Gmail: only on the person's own click (Email
Invitation, Email Contractor) or their own Daily Email to their own sign-in
address. Resend is called with `fetch` (`server/email/resend.ts`); no SDK.

Without both variables set, Resend is off and only Gmail works.

## One-time setup (free plan: 3,000 emails a month, 100 a day)

1. Buy or pick a domain (Cloudflare Registrar runs its DNS too).
2. Sign up at resend.com. Domains > Add Domain: use a subdomain such as
   `mail.<domain>` so the main domain's email is untouched.
3. Click **Sign in to Cloudflare** and allow it: Resend adds its records
   (MX and TXT on `send`, TXT `resend._domainkey`). By hand instead: copy each
   record from Resend into Cloudflare > DNS > Records, name without the domain,
   DKIM as DNS Only, then **Verify DNS Records**.
4. Once the domain shows Verified: API Keys > Create API Key, permission
   **Sending access**, domain = that domain. The key is shown once.
5. Vercel > Settings > Environment Variables (Production only, Sensitive):
   - `RESEND_API_KEY`: the key.
   - `EMAIL_FROM`: an address on the verified domain, e.g. `dwellorz@mail.<domain>`.
   Redeploy.

`RESEND_TEST_ORIGIN` points Resend at a local fake in tests; it is ignored
unless it is a loopback address.
