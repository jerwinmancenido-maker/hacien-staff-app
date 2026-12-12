-- CreateTable
CREATE TABLE `PricelistImportRow` (
    `id` VARCHAR(191) NOT NULL,
    `batchId` VARCHAR(191) NOT NULL,
    `rowNumber` INTEGER NULL,
    `section` VARCHAR(191) NULL,
    `name` VARCHAR(2000) NULL,
    `distributorPartCode` VARCHAR(120) NULL,
    `normalizedMpn` VARCHAR(120) NULL,
    `dp` DECIMAL(15, 2) NULL,
    `dpRaw` VARCHAR(100) NULL,
    `checkPrice` BOOLEAN NOT NULL DEFAULT false,
    `vatIncluded` BOOLEAN NOT NULL DEFAULT true,
    `vatUnsure` BOOLEAN NOT NULL DEFAULT false,
    `stockRemark` VARCHAR(300) NULL,
    `orderBasis` BOOLEAN NOT NULL DEFAULT false,
    `leadTimeDays` INTEGER NULL,
    `quoteDate` DATE NULL,
    `validUntil` DATE NULL,
    `unpriced` BOOLEAN NOT NULL DEFAULT false,
    `classification` ENUM('MATCHED_UNCHANGED', 'MATCHED_CHANGED', 'DATES_ONLY', 'SUGGESTED_MATCH', 'NEAR_MATCH', 'CANDIDATE', 'CONFLICT', 'REJECTED', 'REMOVED') NOT NULL,
    `changeKinds` JSON NULL,
    `flags` JSON NULL,
    `matchedItemId` VARCHAR(191) NULL,
    `matchedCostRecordId` VARCHAR(64) NULL,
    `suggestions` JSON NULL,
    `nearMatches` JSON NULL,
    `conflict` JSON NULL,
    `rejectReason` VARCHAR(300) NULL,
    `suggestedCategory` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `PricelistImportRow_batchId_classification_idx`(`batchId`, `classification`),
    INDEX `PricelistImportRow_normalizedMpn_idx`(`normalizedMpn`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PricelistImportRow` ADD CONSTRAINT `PricelistImportRow_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `PricelistImportBatch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PricelistImportRow` ADD CONSTRAINT `PricelistImportRow_matchedItemId_fkey` FOREIGN KEY (`matchedItemId`) REFERENCES `Item`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

