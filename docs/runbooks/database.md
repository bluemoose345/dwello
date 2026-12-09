# Database runbook

The database is the Supabase project **Dwello** (us-east-1, PostgreSQL 17). Never run any of this against another
Supabase project.

## Credentials

Two kinds of login, kept separate (spec 12.4):

| Purpose | Login | Where it is used |
|---|---|---|
| Migrations and reference seeds | `postgres` (owner, has BYPASSRLS) | Your machine or CI only, via `MIGRATION_DATABASE_URL` |
| Web app runtime | `dwello_web` (member of `dwello_app`) | Vercel `DATABASE_URL` |
| Worker runtime | `dwello_jobs` (member of `dwello_app` and `dwello_worker`) | Worker host `DATABASE_URL` |

`dwello_app` and `dwello_worker` are created by the migrations as NOLOGIN, NOBYPASSRLS roles. The application always
switches into them with `SET LOCAL ROLE`, so row level security applies even if a privileged login is configured by
mistake. Passwords are never stored in the repository or in chat.

### Create the runtime logins (one time, Supabase SQL editor)

Generate two long random passwords in your password manager, then run:

```sql
create role dwello_web login password '<generated password 1>' nobypassrls noinherit;
grant dwello_app to dwello_web with inherit false, set true;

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

- `DATABASE_URL`: transaction pooler (port 6543) with the `dwello_web` login, e.g.
  `postgres://dwello_web.<project-ref>:<password>@<pooler-host>:6543/postgres`
- `SESSION_SECRET`: a long random value
- `AUTH_PROVIDER`: `supabase` once Supabase Auth is connected (next pull request)

`next build` needs no database variables; pages read the database only at request time.

## Free plan limits

The free plan pauses after about a week of inactivity and has no automatic backups or point-in-time recovery. It is
for build and test only. Move to a paid plan before any real tenant data is stored (spec 13.2: daily backups, PITR,
RPO 15 minutes).
