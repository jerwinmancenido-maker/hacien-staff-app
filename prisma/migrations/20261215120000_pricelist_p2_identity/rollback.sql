-- Rollback for 20261215120000_pricelist_p2_identity: drop the five
-- additive identity columns. Data written into them by P2 is derived
-- (row class / configuration key on staged rows) or copied from the
-- staged rows (model / configuration / row class on cost records), so
-- dropping them loses no source data — the staged rows keep the
-- captured model/configuration fields the derivations read.
ALTER TABLE `PricelistImportRow` DROP COLUMN `rowClass`;
ALTER TABLE `PricelistImportRow` DROP COLUMN `configKey`;
ALTER TABLE `ItemCostRecord` DROP COLUMN `model`;
ALTER TABLE `ItemCostRecord` DROP COLUMN `configuration`;
ALTER TABLE `ItemCostRecord` DROP COLUMN `rowClass`;
