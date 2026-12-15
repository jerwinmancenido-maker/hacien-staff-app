-- Rollback for 20261215190000_pricelist_p2r_selection_key_generated
-- (slice P2-R, fix round 3): restore the plain stored column and
-- the fill triggers — the end state of migrations 20261215170000 +
-- 20261215180000. Hand-written; mirrors migration.sql in reverse.
-- Live rows keep their keys throughout: the plain column is
-- backfilled from the same triple the generated column computed,
-- and RETIRED rows stay NULL.

DROP INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`;

ALTER TABLE `PricelistImportBatch` DROP COLUMN `selectionKey`;

ALTER TABLE `PricelistImportBatch` ADD COLUMN `selectionKey` VARCHAR(320) NULL;

UPDATE `PricelistImportBatch`
  SET `selectionKey` = CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`)
  WHERE `status` <> 'RETIRED';

CREATE UNIQUE INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`(`selectionKey`);

CREATE TRIGGER `PricelistImportBatch_selkey_ins` BEFORE INSERT ON `PricelistImportBatch`
FOR EACH ROW
SET NEW.`selectionKey` = IF(NEW.`selectionKey` IS NULL AND NEW.`status` <> 'RETIRED',
  CONCAT(NEW.`sourceFileHash`, '|', NEW.`sheetIdentity`, '|', NEW.`headerRow`),
  NEW.`selectionKey`);

CREATE TRIGGER `PricelistImportBatch_selkey_upd` BEFORE UPDATE ON `PricelistImportBatch`
FOR EACH ROW
SET NEW.`selectionKey` = IF(NEW.`selectionKey` IS NULL AND NEW.`status` <> 'RETIRED',
  CONCAT(NEW.`sourceFileHash`, '|', NEW.`sheetIdentity`, '|', NEW.`headerRow`),
  NEW.`selectionKey`);
