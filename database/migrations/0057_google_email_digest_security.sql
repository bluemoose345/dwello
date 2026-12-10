-- The daily email setting is the person's own (the "self" policy covers the row).
GRANT UPDATE (email_digest, digest_sent_at) ON identity.google_connections TO dwello_app;
--> statement-breakpoint

-- The daily run sends each opted-in person their own digest, with their own
-- access. dwello_scheduler only learns who (ids only), never tokens or addresses.
CREATE OR REPLACE FUNCTION automation.email_digest_users()
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.user_id
  FROM identity.google_connections g
  JOIN identity.users u ON u.id = g.user_id
  WHERE g.status = 'active'
    AND g.email_digest
    AND 'https://www.googleapis.com/auth/gmail.send' = ANY (g.scopes)
    AND u.status = 'active'
  ORDER BY g.user_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION automation.email_digest_users() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION automation.email_digest_users() TO dwello_scheduler;
