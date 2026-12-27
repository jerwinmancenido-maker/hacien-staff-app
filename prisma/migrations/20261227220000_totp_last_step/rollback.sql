-- Rollback for 20261227220000_totp_last_step: drop the column.
-- ORDER MATTERS: roll the APP back first (to a build without totpLastStep),
-- then run this. Prisma reads every User column, so app code that knows the
-- column fails on every User read (all sign-in) if the column is missing.
-- Deploy order is the reverse: migrate first, then the new app.
ALTER TABLE `User` DROP COLUMN `totpLastStep`;
