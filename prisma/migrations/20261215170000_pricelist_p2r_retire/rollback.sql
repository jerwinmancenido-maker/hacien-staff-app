-- Rollback for 20261215170000_pricelist_p2r_retire (slice P2-R).
-- Hand-written; mirrors migration.sql in reverse.
-- ORDER: run 20261215180000's rollback FIRST (it drops the
-- selection-key fill triggers, whose bodies name the selectionKey
-- column this rollback drops); rolling this file back while those
-- triggers stand leaves them referencing a dropped column.
--
-- PRECONDITION, stated plainly: this rollback restores the composite
-- unique index on (sourceFileHash, sheetIdentity, headerRow). If a
-- batch was retired under P2-R and a successor carrying the same
-- selection has since been staged, the rollback stops at the
-- backfill UPDATE below — re-keying the retired row would violate
-- the still-present selectionKey unique index, because the
-- successor holds that key — until one of the pair is removed: the
-- retire was the act that let both exist. Retired rows get their
-- selectionKey backfilled below before the column drops, so no
-- information is lost either way; the enum value RETIRED is NOT
-- removed (MySQL cannot drop an enum value while rows may carry
-- it, and no batch may stand RETIRED when this rollback is the
-- right move — retire is one-way by design).

UPDATE `PricelistImportBatch`
  SET `selectionKey` = CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`)
  WHERE `selectionKey` IS NULL;

-- The composite unique is created BEFORE the selectionKey unique is
-- dropped, as a second fence: in the precondition-violated case the
-- backfill UPDATE above has already stopped the rollback, and if
-- this CREATE were ever reached with duplicates standing it would
-- fail here with the selectionKey index still in place — the
-- rollback stops, but the selection guard never stands down.
CREATE UNIQUE INDEX `PricelistImportBatch_sourceFileHash_sheetIdentity_headerRow_key` ON `PricelistImportBatch`(`sourceFileHash`, `sheetIdentity`, `headerRow`);

DROP INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`;

ALTER TABLE `PricelistImportBatch`
  DROP COLUMN `selectionKey`,
  DROP COLUMN `retiredById`,
  DROP COLUMN `retiredAt`;
