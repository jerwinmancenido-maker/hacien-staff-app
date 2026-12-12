-- Pricelist plan S1 (B1) -- the private pricelist data model
-- (plan: pricelist-plan-FINAL-settled-2026-12-12.md SS3.1, SS3.3, S7A.2 B1).
-- Additive only: three new private tables (PricelistImportBatch,
-- ItemCostRecord, CommittedSourceDesignation), two nullable/defaulted
-- columns on Supplier (K9 holds-stock), and private columns on
-- StoreCatalogueItem (price_valid_until, the review flag, K8 max
-- quantity). No existing column or table is changed or dropped.
-- Rollback: rollback.sql in this folder (proven on a clone, AT-D3).

-- AlterTable
ALTER TABLE `Supplier` ADD COLUMN `holdsStockWithoutPayment` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `stockHoldDays` INTEGER NULL;

-- AlterTable
ALTER TABLE `StoreCatalogueItem` ADD COLUMN `maxOrderQuantity` INTEGER NULL,
    ADD COLUMN `priceValidUntil` DATETIME(3) NULL,
    ADD COLUMN `reviewFlag` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `reviewFlagBatchId` VARCHAR(191) NULL,
    ADD COLUMN `reviewFlaggedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `PricelistImportBatch` (
    `id` VARCHAR(191) NOT NULL,
    `supplierCode` VARCHAR(60) NOT NULL,
    `vendorBrand` VARCHAR(120) NOT NULL,
    `sourceFileName` VARCHAR(191) NOT NULL,
    `sourceFileHash` VARCHAR(64) NOT NULL,
    `listDate` DATE NOT NULL,
    `validUntil` DATE NULL,
    `newCount` INTEGER NOT NULL DEFAULT 0,
    `changedCount` INTEGER NOT NULL DEFAULT 0,
    `datesOnlyCount` INTEGER NOT NULL DEFAULT 0,
    `removedCount` INTEGER NOT NULL DEFAULT 0,
    `conflictCount` INTEGER NOT NULL DEFAULT 0,
    `nearMatchCount` INTEGER NOT NULL DEFAULT 0,
    `status` ENUM('STAGED', 'REVIEWED', 'APPLIED', 'REJECTED', 'ROLLED_BACK') NOT NULL DEFAULT 'STAGED',
    `createdById` VARCHAR(64) NOT NULL,
    `appliedById` VARCHAR(64) NULL,
    `appliedAt` DATETIME(3) NULL,
    `rolledBackById` VARCHAR(64) NULL,
    `rolledBackAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `PricelistImportBatch_supplierCode_listDate_idx`(`supplierCode`, `listDate`),
    INDEX `PricelistImportBatch_status_idx`(`status`),
    INDEX `PricelistImportBatch_sourceFileHash_idx`(`sourceFileHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ItemCostRecord` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `supplierCode` VARCHAR(60) NOT NULL,
    `distributorPartCode` VARCHAR(120) NULL,
    `normalizedMpn` VARCHAR(120) NOT NULL,
    `dp` DECIMAL(15, 2) NOT NULL,
    `vatIncluded` BOOLEAN NOT NULL DEFAULT true,
    `vatUnsure` BOOLEAN NOT NULL DEFAULT false,
    `stockRemark` VARCHAR(300) NULL,
    `orderBasis` BOOLEAN NOT NULL DEFAULT false,
    `leadTimeDays` INTEGER NULL,
    `quoteDate` DATE NULL,
    `validUntil` DATE NULL,
    `status` ENUM('ACTIVE', 'RETIRED', 'SUPERSEDED') NOT NULL DEFAULT 'ACTIVE',
    `createdById` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ItemCostRecord_itemId_status_idx`(`itemId`, `status`),
    INDEX `ItemCostRecord_batchId_idx`(`batchId`),
    INDEX `ItemCostRecord_normalizedMpn_idx`(`normalizedMpn`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommittedSourceDesignation` (
    `id` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `designatedById` VARCHAR(64) NOT NULL,
    `designatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `evidenceRef` VARCHAR(300) NOT NULL,
    `scope` VARCHAR(300) NOT NULL,
    `revokedById` VARCHAR(64) NULL,
    `revokedAt` DATETIME(3) NULL,
    `revokeReason` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CommittedSourceDesignation_batchId_revokedAt_idx`(`batchId`, `revokedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `StoreCatalogueItem` ADD CONSTRAINT `StoreCatalogueItem_reviewFlagBatchId_fkey` FOREIGN KEY (`reviewFlagBatchId`) REFERENCES `PricelistImportBatch`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ItemCostRecord` ADD CONSTRAINT `ItemCostRecord_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ItemCostRecord` ADD CONSTRAINT `ItemCostRecord_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `PricelistImportBatch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommittedSourceDesignation` ADD CONSTRAINT `CommittedSourceDesignation_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `PricelistImportBatch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

