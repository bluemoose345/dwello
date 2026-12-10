# Google (Gmail sending and the Dwello calendar)

Each person connects their own Google account from **Account > Connect Google**.
Dwello asks Google for two permissions only:

- `gmail.send`: send email as them when they press Send. It cannot read mail.
- `calendar.app.created`: create a separate "Dwellorz" calendar and manage its
  events. It cannot see or change their other calendars.

Refresh tokens are encrypted with `GOOGLE_TOKEN_KEY` (AES-256-GCM, bound to the
user id) and readable only by that person's own database session. Disconnect
deletes the Dwellorz calendar, revokes the grant at Google and deletes the token.

## Calendar sync

The Dwellorz calendar holds, for each workspace, what that person sees there:
contractor visits (staff: every visit they may see; tenants: visits for their
home), open inspections and the next due date of preventive service, from today
to 180 days ahead. Events have a title, the address and a link; no prices, notes
or entry instructions. It syncs:

- right after connecting and on **Sync Now**;
- after any change to visits, work orders, inspections or preventive schedules
  in the workspace (`requestCalendarSync`, run after the response);
- in the daily run (`/api/cron/daily`).

Upcoming events of anything cancelled, or no longer visible to the person, are
removed. Past events stay.

## Gmail sending

Email goes out only when the person presses a button, from their own Gmail,
to an address Dwello already holds; the form never takes a recipient:

- **Email Invitation** (People): appears with a link that was just created or
  renewed. The server checks the link's token against the invitation before
  sending to the invited address. Audited as `invitation.emailed`.
- **Email Contractor** (work order, Contractor card): subject and message are
  editable; the recipient is the assigned contact's email, else the company's.
  Each email sent is added to the work order's contact log.

Both need `message.send` or `membership.invite` as before, plus Gmail granted
(or, without Google, Resend set up: see `resend.md`).
If Google has removed access, the connection is marked and the person is asked
to reconnect.

## Daily Email

Off until the person turns it on (Account > Email > Daily Email). The daily
run (`/api/cron/daily`) then sends that person one email with their new unread
notifications since the last one (at most the last 24 hours, 50 items): from
and to their own Gmail when Google is connected, otherwise through Resend to
their sign-in address (see `resend.md`). Nobody else is emailed. Nothing new
means no email. The setting lives in `identity.email_settings` (self RLS);
`automation.email_digest_users()` gives the scheduler ids only, and each digest
is read in that person's own scope.

## One-time setup (Google Cloud, free)

1. In the Google Cloud console create a project (e.g. "Dwellorz").
2. APIs & Services > Library: enable **Gmail API** and **Google Calendar API**.
3. Google Auth Platform > Get Started: app name "Dwellorz", support email,
   audience **External**, contact email.
4. Data Access > Add or Remove Scopes: `.../auth/gmail.send` and
   `.../auth/calendar.app.created` (plus `openid` and `email`).
5. Clients > Create Client > **Web application**. Authorized redirect URI:
   `https://<production domain>/account/google/callback`. Copy the client ID
   and secret (the secret is shown once).
6. Audience > **Publish app** (In production). In Testing, Google signs
   people out every 7 days. Until Google verifies the app, people see a
   "Google hasn't verified this app" screen (Advanced > Go to Dwellorz), and at
   most 100 people can ever connect.
7. Vercel > Settings > Environment Variables (Production, Sensitive):
   `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY`
   (`openssl rand -hex 32`, or a random password of 32+ characters from a
   password manager). Production only, so previews never sync. Redeploy.

`NEXT_PUBLIC_APP_URL` (or, on Vercel, the production domain) decides the
redirect URI and the links in calendar events.
