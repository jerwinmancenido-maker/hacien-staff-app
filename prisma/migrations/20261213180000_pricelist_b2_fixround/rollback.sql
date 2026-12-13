-- Rollback for 20261213180000_pricelist_b2_fixround: drops the
-- matched-Item state column and returns the batch hash to a plain
-- (non-unique) index. The column is derived staging state, recomputed
-- by any later staging, so dropping it loses nothing applied.
ALTER TABLE `PricelistImportRow` DROP COLUMN `matchedItemActive`;
DROP INDEX `PricelistImportBatch_sourceFileHash_key` ON `PricelistImportBatch`;
CREATE INDEX `PricelistImportBatch_sourceFileHash_idx` ON `PricelistImportBatch`(`sourceFileHash`);
