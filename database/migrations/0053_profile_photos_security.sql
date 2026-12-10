-- Profile photos: a person changes or removes only their own (the "self"
-- policy on user_profiles); members of the same workspace may read them.
GRANT UPDATE (photo, photo_updated_at) ON identity.user_profiles TO dwello_app;
