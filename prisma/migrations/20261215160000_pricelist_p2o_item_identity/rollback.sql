-- Rollback for 20261215160000_pricelist_p2o_item_identity
-- (slice P2-O, panel M3): drop the stored composed identity.
-- Hand-written; mirrors migration.sql in reverse.
ALTER TABLE `Item` DROP COLUMN `pricelistIdentity`;
