-- Pricelist S3 (build item B3): the apply journal on the import batch.
-- Review stores the person's decisions + their digest here; apply adds
-- the effect list it wrote; rollback adds its own record. Each act
-- writes its journal slice inside the same transaction as the act
-- itself (§3.1.1(b) — one transaction per batch), so the journal can
-- never describe a half-committed apply, and rollback reverses exactly
-- what the journal lists.
ALTER TABLE `PricelistImportBatch` ADD COLUMN `applyJournal` JSON NULL;
