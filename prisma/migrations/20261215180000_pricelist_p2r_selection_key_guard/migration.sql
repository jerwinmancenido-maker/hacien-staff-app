-- Slice P2-R, fix round (panel M1): the selection guarantee's
-- database backstop. Migration 20261215170000 moved the selection
-- unique onto the stored selectionKey column, which only the
-- staging service writes. A batch inserted out-of-band — the §8
-- transfer's raw payload above all — could land with selectionKey
-- NULL and stand outside the guarantee by omission. These triggers
-- fill the key on any insert or update that would leave a
-- non-RETIRED batch key-less, computing exactly the staging
-- service's selectionKeyFor value. They never override a key that
-- is present, and they never fill a RETIRED row (the retire act's
-- own update sets status + NULL key in one statement; the trigger
-- sees the RETIRED status and leaves the key released).
-- Single-SET bodies: no BEGIN/END, so no DELIMITER handling.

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
