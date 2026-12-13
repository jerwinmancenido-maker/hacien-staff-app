-- Rollback for 20261213190000_pricelist_b3_apply_journal: drops the
-- apply journal. A batch applied under B3 loses its reversal record —
-- roll back any APPLIED B3 batch before running this.
ALTER TABLE `PricelistImportBatch` DROP COLUMN `applyJournal`;
