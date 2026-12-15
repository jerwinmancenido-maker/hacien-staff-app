-- Rollback for 20261215170000_pricelist_p2r_retire (slice P2-R).
-- Hand-written; mirrors migration.sql in reverse.
--
-- PRECONDITION, stated plainly: this rollback restores the composite
-- unique index on (sourceFileHash, sheetIdentity, headerRow). If a
-- batch was retired under P2-R and a successor carrying the same
-- selection has since been staged, the restored index cannot be
-- created until one of the pair is removed — the retire was the
-- act that let both exist. Retired rows get their selectionKey
-- backfilled below before the column drops, so no information is
-- lost either way; the enum value RETIRED is NOT removed (MySQL
-- cannot drop an enum value while rows may carry it, and no batch
-- may stand RETIRED when this rollback is the right move — retire
-- is one-way by design).

UPDATE `PricelistImportBatch`
  SET `selectionKey` = CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`)
  WHERE `selectionKey` IS NULL;

-- The composite unique is created BEFORE the selectionKey unique is
-- dropped: if the precondition above is violated (a retired original
-- and its same-selection successor both stand), the CREATE fails
-- here with the selectionKey index still in place — the rollback
-- stops, but the selection guard never stands down.
CREATE UNIQUE INDEX `PricelistImportBatch_sourceFileHash_sheetIdentity_headerRow_key` ON `PricelistImportBatch`(`sourceFileHash`, `sheetIdentity`, `headerRow`);

DROP INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`;

ALTER TABLE `PricelistImportBatch`
  DROP COLUMN `selectionKey`,
  DROP COLUMN `retiredById`,
  DROP COLUMN `retiredAt`;
