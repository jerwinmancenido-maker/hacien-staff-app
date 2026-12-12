-- Rollback for 20261213120000_pricelist_b2_import_rows (plan §3.1, B2).
-- Drops ONLY the staged-row table this migration created. Staged rows are
-- un-applied import work: dropping the table discards staged imports that
-- were never applied (no Item, cost record or catalogue data lives here —
-- apply is B3 and writes elsewhere). Run only while no staged import
-- still needs review.
ALTER TABLE `PricelistImportRow` DROP FOREIGN KEY `PricelistImportRow_matchedItemId_fkey`;
ALTER TABLE `PricelistImportRow` DROP FOREIGN KEY `PricelistImportRow_batchId_fkey`;
DROP TABLE `PricelistImportRow`;
