-- Rollback for 20261215150000_pricelist_p2o_options (slice P2-O).
-- Reverses the additive migration in dependency order. Any option
-- Items, option cost records and links written by a Phase B apply
-- are data, not schema: rolling the SCHEMA back drops them with
-- the table/columns, so run this only on a database whose Phase B
-- applies have themselves been rolled back (or a fresh clone).
ALTER TABLE `ItemOptionLink` DROP FOREIGN KEY `ItemOptionLink_optionItemId_fkey`;
ALTER TABLE `ItemOptionLink` DROP FOREIGN KEY `ItemOptionLink_unitItemId_fkey`;
ALTER TABLE `ItemOptionLink` DROP FOREIGN KEY `ItemOptionLink_batchId_fkey`;
DROP TABLE `ItemOptionLink`;
ALTER TABLE `PricelistImportRow` DROP COLUMN `optionAttach`;
ALTER TABLE `Item` DROP COLUMN `isOption`;
