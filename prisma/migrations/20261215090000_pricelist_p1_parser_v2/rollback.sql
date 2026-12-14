-- Rollback for 20261215090000_pricelist_p1_parser_v2: drops the
-- parser v2 capture columns. The values are staged evidence only —
-- nothing applied (no Item, no cost record) ever reads them — so
-- dropping them loses no applied state; a batch staged by parser
-- v2 simply returns to parser v1's staged shape.
ALTER TABLE `PricelistImportRow` DROP COLUMN `srp`;
ALTER TABLE `PricelistImportRow` DROP COLUMN `configuration`;
ALTER TABLE `PricelistImportRow` DROP COLUMN `model`;
