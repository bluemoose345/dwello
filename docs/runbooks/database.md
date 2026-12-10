# Database runbook

The database is the Supabase project **Dwello** (us-east-1, PostgreSQL 17). Never run any of this against another
Supabase project.

## Credentials

Two kinds of login, kept separate (spec 12.4):

| Purpose | Login | Where it is used |
|---|---|---|
| Migrations and reference seeds | `postgres` (owner, has BYPASSRLS) | Your machine or CI only, via `MIGRATION_DATABASE_URL` |
| Web app runtime | `dwello_web` (member of `dwello_app` and `dwello_scheduler`) | Vercel `DATABASE_URL` |
| Worker runtime | `dwello_jobs` (member of `dwello_app` and `dwello_worker`) | Worker host `DATABASE_URL` |

`dwello_app`, `dwello_worker` and `dwello_scheduler` are created by the migrations as NOLOGIN, NOBYPASSRLS roles.
`dwello_scheduler` may only call `automation.scheduled_members()` (the daily reminder sweep's member list); migration
0037 grants it to `dwello_web` when that login exists. The application always
switches into them with `SET LOCAL ROLE`, so row level security applies even if a privileged login is configured by
mistake. Passwords are never stored in the repository or in chat.

### Create the runtime logins (one time, Supabase SQL editor)

Generate two long random passwords in your password manager, then run:

```sql
create role dwello_web login password '<generated password 1>' nobypassrls noinherit;
grant dwello_app to dwello_web with inherit false, set true;
grant dwello_scheduler to dwello_web with inherit false, set true; -- once migration 0037 has run

create role dwello_jobs login password '<generated password 2>' nobypassrls noinherit;
grant dwello_app to dwello_jobs with inherit false, set true;
grant dwello_worker to dwello_jobs with inherit false, set true;
```

These logins have no privileges of their own; they can only act after switching into a runtime role.

## Migrations

```bash
export MIGRATION_DATABASE_URL='postgres://postgres.<project-ref>:<password>@<pooler-host>:5432/postgres'
npm run db:migrate   # applies database/migrations in order, recorded in drizzle.__drizzle_migrations
npm run db:seed      # permissions, system roles, property types (idempotent)
```

Rules:

- Change the Drizzle schema (`modules/*/schema.ts`, `server/*/schema.ts`), then `npm run db:generate -- --name <change>`
  and commit the generated SQL. Hand-written SQL (policies, triggers, grants) goes in a custom migration:
  `npx drizzle-kit generate --custom --name <change>`.
- **Never edit a migration that has been applied anywhere.** Add a new one. Breaking changes use expand, migrate,
  contract.
- **Default deny:** there are no default privileges. Each new table's migration must grant `dwello_app` exactly what it
  needs, enable and force row level security, and add the `organization_isolation` policy.
- CI checks that the schema and committed migrations agree, and runs a fresh install twice.

## Vercel environment variables

Set in Vercel > Project > Settings > Environment Variables (Production and Preview):

| Name | Value | Secret? |
|---|---|---|
| `AUTH_PROVIDER` | `supabase` | No |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` | No (sent to browsers) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase > Project Settings > API keys > publishable key | No (sent to browsers) |
| `DATABASE_URL` | transaction pooler (port 6543) with the `dwello_web` login, e.g. `postgres://dwello_web.<project-ref>:<password>@<pooler-host>:6543/postgres` | **Yes**: mark it Sensitive |
| `SUPABASE_SECRET_KEY` | a Supabase secret key (`sb_secret_...`), see below | **Yes**: mark it Sensitive |
| `NEXT_PUBLIC_APP_URL` | optional; the production URL once a custom domain exists | No |
| `CRON_SECRET` | 64 random hex characters (`openssl rand -hex 32`); Vercel Cron sends it to `/api/cron/daily` | **Yes**: mark it Sensitive |

Connections to Supabase hosts always use TLS, verified against Supabase's root CA (bundled in
`server/db/supabase-ca.ts`), so the URL needs no `sslmode`; any ssl settings in it are ignored for Supabase hosts.

Do not install the Supabase "Vercel integration": it copies the `postgres` owner password and other keys into every
Vercel environment, which the runtime does not need.

### The Supabase secret key (for accepting invitations)

The site uses the secret key for one thing only: creating the login of someone new who accepts an invitation
(`auth.admin.createUser`, which sends no email). Without it, people who already have a login can still accept, and the
People page shows a warning.

1. Supabase > **Project Settings > API Keys**. Under **Secret keys**, choose **New secret key**, name it
   `vercel-dwello`, and copy it. It starts with `sb_secret_`.
2. Vercel > project **dwello** > **Settings > Environment Variables** > **Add**. Key `SUPABASE_SECRET_KEY`, paste the
   value, tick **Production** and **Preview**, turn **Sensitive** on, and save.
3. Redeploy (or merge the next change) so the running site picks it up.

Never put it in a `NEXT_PUBLIC_` variable, the repository or chat. To rotate it, create a new secret key, replace the
Vercel value, redeploy, then delete the old key in Supabase. `SESSION_SECRET` is only for the local demo sign-in and is
not needed on Vercel.

`next build` needs no database variables; pages read the database only at request time.

## Supabase Auth settings (one time, Supabase dashboard)

Supabase Auth only proves who someone is. Whether they can use Dwello is decided by `identity.users` and their
memberships, so an account that exists only in Supabase Auth still cannot get in.

1. **Authentication > Sign In / Providers**: turn **Allow new users to sign up** off (Dwello is invite-only; accounts
   are created by administrators). Under **Email**, keep it enabled with **Confirm email** on and set the minimum
   password length to 12 (Dwello also enforces this).
2. **Authentication > URL Configuration**: Site URL = the production URL (e.g. `https://dwello-lyart.vercel.app`).
   Redirect URLs: `https://dwello-lyart.vercel.app/**`, `https://*-dwello5.vercel.app/**` (previews) and
   `http://localhost:3000/**` (local work).
3. **Authentication > Emails > Reset Password** (recommended): replace the link with
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password` so the link also works
   when opened in a different browser from the one that asked for it. The default link works too, but only in the
   same browser.
4. Leaked-password protection (Authentication > Attack Protection) needs the Pro plan; turn it on after upgrading.

Email: until a custom SMTP provider is configured, Supabase's built-in sender only delivers to members of the
Supabase organization and is heavily rate limited. That is enough for testing; set up an email provider before
inviting real users.

## First administrator (one time)

1. In Supabase > Authentication > Users > **Add user > Create new user**, enter your email and a password and tick
   **Auto Confirm User**. Copy the new user's **UID**.
2. Link it to Dwello as the first organization administrator (owner login, SQL editor). Replace the four values:

```sql
with u as (
  insert into identity.users (email, email_verified_at, status, auth_provider, auth_subject)
  values (lower('<email>'), now(), 'active', 'supabase', '<supabase user UID>')
  returning id
), p as (
  insert into identity.user_profiles (user_id, display_name) select id, '<your name>' from u
), o as (
  insert into identity.organizations (name, slug) values ('<organization name>', '<organization-slug>')
  returning id
), m as (
  insert into identity.organization_memberships (organization_id, user_id, status)
  select o.id, u.id, 'active' from o, u
  returning id, organization_id
), r as (
  insert into identity.role_assignments (organization_id, membership_id, role_id, scope_type, reason)
  select m.organization_id, m.id, roles.id, 'organization', 'First administrator (bootstrap)'
  from m, identity.roles where roles.key = 'org_admin'
)
insert into audit.audit_logs (organization_id, actor_user_id, action, resource_type, resource_id, outcome, details)
select m.organization_id, u.id, 'organization.bootstrapped', 'organization', m.organization_id, 'success',
       '{"via": "runbook"}'::jsonb
from m, u;
```

Everyone after that is invited from inside Dwello: **Manager portal > People > Invite someone** creates a private
link for the administrator to send themselves. Dwello never emails it.

## Free plan limits

The free plan pauses after about a week of inactivity and has no automatic backups or point-in-time recovery. It is
for build and test only. Move to a paid plan before any real tenant data is stored (spec 13.2: daily backups, PITR,
RPO 15 minutes).
