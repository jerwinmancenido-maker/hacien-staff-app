-- Identity composition (full-scope staging plan §4.1/§4.2, slice P2).
-- Additive only: the staged row gains its stored identity components
-- (row class + derived configuration key), and the cost record gains
-- the full composed identity of its creating row (model, configuration,
-- row class) so future-list matching matches on the composed identity.
-- All columns nullable; rows and records written before P2 read as null
-- and derivations fall back exactly as they did before this slice.
ALTER TABLE `PricelistImportRow` ADD COLUMN `rowClass` VARCHAR(16) NULL;
ALTER TABLE `PricelistImportRow` ADD COLUMN `configKey` VARCHAR(1000) NULL;
ALTER TABLE `ItemCostRecord` ADD COLUMN `model` VARCHAR(1000) NULL;
ALTER TABLE `ItemCostRecord` ADD COLUMN `configuration` VARCHAR(1000) NULL;
ALTER TABLE `ItemCostRecord` ADD COLUMN `rowClass` VARCHAR(16) NULL;
