-- Conversations: privileges and row level security. Messages are insert-only;
-- a conversation changes only when its last message was sent, and a
-- participant only their read, star and archive state. The runtime role never deletes.
GRANT SELECT, INSERT ON messaging.conversations, messaging.conversation_participants, messaging.messages TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (last_message_at) ON messaging.conversations TO dwello_app;
--> statement-breakpoint
GRANT UPDATE (last_read_at, archived_at, starred_at) ON messaging.conversation_participants TO dwello_app;
--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['messaging.conversations', 'messaging.conversation_participants', 'messaging.messages']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY organization_isolation ON %s FOR ALL TO dwello_app '
      'USING (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible())) '
      'WITH CHECK (organization_id = (SELECT app.current_organization_id()) AND (SELECT app.current_organization_accessible()))',
      target
    );
  END LOOP;
END
$$;
