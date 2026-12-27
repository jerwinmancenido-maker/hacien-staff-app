-- Parser v2 (full-scope staging plan §3.1, slice P1) — model,
-- configuration and SRP capture on the staged import row.
--
-- Additive in shape: three new NULLABLE columns on
-- PricelistImportRow, nothing else. `model` and `configuration`
-- carry the first half of per-row identity (model + configuration +
-- part code, plan §3.1) in the plan's own widths — VarChar(1000)
-- each — and `srp` carries the sheet's SRP as evidence only, never
-- a selling price. Existing rows keep NULL in all three (they were
-- staged by parser v1, which captured none of them); no backfill is
-- possible or attempted — the values exist only in the source
-- sheets, and re-deriving them here would be guessing.
--
-- Hazard: none for existing data — the columns are new and
-- nullable, no index or constraint changes, no row is touched.
-- The parser caps model/configuration at 1000 characters at parse
-- time (sliced + flagged), so no staged write can exceed the
-- columns this migration creates.
-- Rollback: rollback.sql in this folder.

ALTER TABLE `PricelistImportRow` ADD COLUMN `model` VARCHAR(1000) NULL;
ALTER TABLE `PricelistImportRow` ADD COLUMN `configuration` VARCHAR(1000) NULL;
ALTER TABLE `PricelistImportRow` ADD COLUMN `srp` DECIMAL(15, 2) NULL;
