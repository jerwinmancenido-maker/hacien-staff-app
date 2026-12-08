-- Settings PR 7: append `reveal` to the AuditAction enum (a settings
-- manager revealing a stored full account number is audit-logged).
-- Appended at the end so existing rows keep their values (MySQL ENUM
-- order). No backfill.
ALTER TABLE `AuditLog` MODIFY `action` ENUM('create', 'update', 'archive', 'restore', 'void', 'login', 'login_failed', 'login_2fa_pending', 'settings_change', 'email_draft', 'download', 'delete', 'send_email', 'import', 'catalogue_auto_draft', 'seed_create', 'seed_publish_attempt', 'reveal') NOT NULL;
