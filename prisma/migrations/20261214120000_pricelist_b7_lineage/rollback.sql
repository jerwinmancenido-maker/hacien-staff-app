-- Rollback for 20261214120000_pricelist_b7_lineage.
-- Restores the file-level §3.1.1(c) guard: the composite selection-key
-- unique is replaced by the single-column unique on sourceFileHash
-- from 20261213180000_pricelist_b2_fixround, the amendment's columns
-- are dropped from PricelistImportBatch, and the two lineage tables
-- are dropped.
--
-- NAMED HAZARD: recreating the single-column unique FAILS if two
-- batches share a sourceFileHash under different selections (exactly
-- what the amendment permits). Roll the batches back / delete the
-- extra-selection stagings first, or restore from the pre-migration
-- backup instead. The lineage tables and columns carry data no other
-- table reads once the code is reverted; dropping them loses the
-- lineage labels, tombstones, redirects and classification snapshots
-- recorded since the migration ran.

DROP INDEX `PricelistImportBatch_sourceFileHash_sheetIdentity_headerRow_key` ON `PricelistImportBatch`;
CREATE UNIQUE INDEX `PricelistImportBatch_sourceFileHash_key` ON `PricelistImportBatch`(`sourceFileHash`);

ALTER TABLE `PricelistImportBatch` DROP COLUMN `sheetIdentity`,
    DROP COLUMN `headerRow`,
    DROP COLUMN `lineageLabel`,
    DROP COLUMN `classificationPredecessorId`,
    DROP COLUMN `classificationBaseline`,
    DROP COLUMN `classificationStale`;

DROP TABLE `PricelistLineageRedirect`;
DROP TABLE `PricelistLineage`;
