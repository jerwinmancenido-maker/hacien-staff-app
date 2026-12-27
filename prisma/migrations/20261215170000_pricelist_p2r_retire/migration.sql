-- Slice P2-R (full-scope plan §6.2): the retire act's storage.
-- (1) RETIRED joins the batch status enum. (2) The retire stamp
-- (retiredById / retiredAt), following the applied*/rolledBack*
-- pattern. (3) The selection key becomes a stored, nullable column:
-- the staging service writes it at create, the retire act NULLs it,
-- and the unique index moves onto it — MySQL unique indexes admit
-- any number of NULLs, so a retired batch's selection is released
-- while every live selection keeps the one-staging-per-selection
-- guarantee the composite index used to give. The backfill runs
-- before the new unique is created; existing rows were unique under
-- the old composite index, so the backfilled keys cannot collide.

ALTER TABLE `PricelistImportBatch` MODIFY `status` ENUM('STAGED', 'REVIEWED', 'APPLIED', 'REJECTED', 'ROLLED_BACK', 'RETIRED') NOT NULL DEFAULT 'STAGED';

ALTER TABLE `PricelistImportBatch`
  ADD COLUMN `selectionKey` VARCHAR(320) NULL,
  ADD COLUMN `retiredById` VARCHAR(64) NULL,
  ADD COLUMN `retiredAt` DATETIME(3) NULL;

UPDATE `PricelistImportBatch`
  SET `selectionKey` = CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`);

DROP INDEX `PricelistImportBatch_sourceFileHash_sheetIdentity_headerRow_key` ON `PricelistImportBatch`;

CREATE UNIQUE INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`(`selectionKey`);
