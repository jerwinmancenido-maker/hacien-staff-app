-- Rollback for 20261215190000_pricelist_p2r_selection_key_generated
-- (slice P2-R, fix round 3): restore the plain stored column — the
-- end state of migration 20261215170000 (20261215180000 ships as a
-- no-op in this PR, so no triggers are recreated). Hand-written;
-- mirrors migration.sql in reverse. Live rows keep their keys
-- throughout: the plain column is backfilled from the same triple
-- the generated column computed, and RETIRED rows stay NULL. In
-- this rolled-back state the staging service is again the writer
-- of the key (its create names the column), which is exactly the
-- 170000 contract.

DROP INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`;

ALTER TABLE `PricelistImportBatch` DROP COLUMN `selectionKey`;

ALTER TABLE `PricelistImportBatch` ADD COLUMN `selectionKey` VARCHAR(320) NULL;

UPDATE `PricelistImportBatch`
  SET `selectionKey` = CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`)
  WHERE `status` <> 'RETIRED';

CREATE UNIQUE INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`(`selectionKey`);
