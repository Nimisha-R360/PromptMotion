-- Admin passwords: an admin must choose their own password before using the console. True for the starting admin
-- (created with the password written in the code) and for admins added by another admin (they get a temporary one).
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
-- nobody could change a password before this, so the starting admin still has the starting password
UPDATE admin_users SET must_change_password = true WHERE is_default;
