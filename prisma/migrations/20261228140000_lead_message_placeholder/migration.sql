-- LEAD-2026-000023 hardening: the placeholder-message flag on Lead.
-- Follows the possibleDuplicate pattern exactly: a Boolean staff hint,
-- never a refusal. Existing rows default to false — no stored message
-- is rewritten by this migration; payloadJson keeps every submission
-- verbatim, and the flag is set only by the intake going forward.

ALTER TABLE `Lead` ADD COLUMN `messagePlaceholder` BOOLEAN NOT NULL DEFAULT false;
