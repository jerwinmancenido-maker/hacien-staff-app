-- Rollback for 20261213090000_pricelist_b1_data_model (AT-D3).
-- Reverses the migration exactly: drops the three private tables and
-- the added columns. Run only while no pricelist data must be kept.

-- DropForeignKey
ALTER TABLE `StoreCatalogueItem` DROP FOREIGN KEY `StoreCatalogueItem_reviewFlagBatchId_fkey`;

-- DropForeignKey
ALTER TABLE `ItemCostRecord` DROP FOREIGN KEY `ItemCostRecord_itemId_fkey`;

-- DropForeignKey
ALTER TABLE `ItemCostRecord` DROP FOREIGN KEY `ItemCostRecord_batchId_fkey`;

-- DropForeignKey
ALTER TABLE `CommittedSourceDesignation` DROP FOREIGN KEY `CommittedSourceDesignation_batchId_fkey`;

-- AlterTable
ALTER TABLE `Supplier` DROP COLUMN `holdsStockWithoutPayment`,
    DROP COLUMN `stockHoldDays`;

-- AlterTable
ALTER TABLE `StoreCatalogueItem` DROP COLUMN `maxOrderQuantity`,
    DROP COLUMN `priceValidUntil`,
    DROP COLUMN `reviewFlag`,
    DROP COLUMN `reviewFlagBatchId`,
    DROP COLUMN `reviewFlaggedAt`;

-- DropTable
DROP TABLE `PricelistImportBatch`;

-- DropTable
DROP TABLE `ItemCostRecord`;

-- DropTable
DROP TABLE `CommittedSourceDesignation`;

