-- Rollback for 20261215180000_pricelist_p2r_selection_key_guard
-- (slice P2-R, fix round): drop the selection-key fill triggers.
-- Hand-written; mirrors migration.sql in reverse. Rows already
-- filled keep their keys (the column and its unique index, from
-- migration 20261215170000, are untouched by this rollback).

DROP TRIGGER IF EXISTS `PricelistImportBatch_selkey_ins`;
DROP TRIGGER IF EXISTS `PricelistImportBatch_selkey_upd`;
