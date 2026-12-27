-- Slice P2-R, fix round 3: selectionKey becomes a GENERATED column.
--
-- Why the mechanism changes: the fill triggers first written as
-- migration 20261215180000 (the panel-M1 enforcement) fail on any
-- server with binary logging on and no SUPER /
-- log_bin_trust_function_creators for the migration user — error
-- 1419, proven by this PR's own Actions verify run, and a live
-- risk on the production MariaDB for the same reason. That
-- migration therefore ships as a deliberate no-op in this PR, and
-- a STORED generated column carries the guarantee structurally,
-- with no triggers, no definer and no privilege beyond ALTER:
--
--   selectionKey = the selection triple for every non-RETIRED row,
--                  NULL for a RETIRED row — computed by the database
--                  from the row itself, on every insert and update.
--
-- No writer can omit it, null it, or falsify it (a generated column
-- accepts no written value at all), so the one-staging-per-selection
-- unique index now covers every insert path by construction —
-- the staging service, the §8 transfer's raw payload, any future
-- writer. The retire act no longer writes the key either: flipping
-- the status to RETIRED recomputes it to NULL in the same act.

-- Belt and braces for development databases that applied the
-- pre-amendment trigger version of 20261215180000: on any database
-- that runs this PR's chain as shipped, no triggers exist.
DROP TRIGGER IF EXISTS `PricelistImportBatch_selkey_ins`;
DROP TRIGGER IF EXISTS `PricelistImportBatch_selkey_upd`;

ALTER TABLE `PricelistImportBatch` DROP COLUMN `selectionKey`;

ALTER TABLE `PricelistImportBatch` ADD COLUMN `selectionKey` VARCHAR(320) GENERATED ALWAYS AS (CASE WHEN `status` <> 'RETIRED' THEN CONCAT(`sourceFileHash`, '|', `sheetIdentity`, '|', `headerRow`) ELSE NULL END) STORED;

CREATE UNIQUE INDEX `PricelistImportBatch_selectionKey_key` ON `PricelistImportBatch`(`selectionKey`);
