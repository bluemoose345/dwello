-- Email settings are personal: a person reads and changes only their own row,
-- in any workspace (the "self" policy). No other member, report or backup reaches them.
GRANT SELECT, INSERT ON identity.email_settings TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (daily_email, daily_email_sent_at) ON identity.email_settings TO dwello_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE UPDATE ON identity.email_settings FOR EACH ROW EXECUTE FUNCTION app.touch_row();
--> statement-breakpoint
ALTER TABLE identity.email_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE identity.email_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY self ON identity.email_settings FOR ALL TO dwello_app
  USING (user_id = (SELECT app.current_user_id()))
  WITH CHECK (user_id = (SELECT app.current_user_id()));
--> statement-breakpoint
-- The daily email no longer needs Google: carry over everyone who turned it on.
INSERT INTO identity.email_settings (user_id, daily_email, daily_email_sent_at)
SELECT g.user_id, true, g.digest_sent_at FROM identity.google_connections g WHERE g.email_digest
ON CONFLICT (user_id) DO NOTHING;
--> statement-breakpoint
-- The daily run sends each opted-in person their own digest, with their own
-- access. dwello_scheduler only learns who (ids only), never addresses.
CREATE OR REPLACE FUNCTION automation.email_digest_users()
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT s.user_id
  FROM identity.email_settings s
  JOIN identity.users u ON u.id = s.user_id
  WHERE s.daily_email
    AND u.status = 'active'
  ORDER BY s.user_id
$$;
