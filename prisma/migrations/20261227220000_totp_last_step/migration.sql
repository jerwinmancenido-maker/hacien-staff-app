-- N6 (Duet audit 2026-12-27): remember the last accepted TOTP step per user,
-- so a two-step code can be used only once. Additive and nullable: existing
-- rows read NULL, which accepts the next valid code as before.
ALTER TABLE `User` ADD COLUMN `totpLastStep` INTEGER NULL;
