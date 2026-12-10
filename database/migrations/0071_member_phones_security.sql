-- Redeeming an invitation carries its phone number to the new membership.
CREATE OR REPLACE FUNCTION identity.copy_invitation_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE identity.organization_memberships m SET phone = NEW.phone
  WHERE m.organization_id = NEW.organization_id AND m.user_id = NEW.redeemed_by AND m.phone IS NULL;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION identity.copy_invitation_phone() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER invitations_copy_phone AFTER UPDATE OF redeemed_at ON identity.invitations
FOR EACH ROW WHEN (NEW.redeemed_at IS NOT NULL AND OLD.redeemed_at IS NULL AND NEW.phone IS NOT NULL)
EXECUTE FUNCTION identity.copy_invitation_phone();
