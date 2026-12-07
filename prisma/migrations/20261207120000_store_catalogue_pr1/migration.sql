-- AlterTable
ALTER TABLE `AuditLog` MODIFY `action` ENUM('create', 'update', 'archive', 'restore', 'void', 'login', 'login_failed', 'login_2fa_pending', 'settings_change', 'email_draft', 'download', 'delete', 'send_email', 'import', 'catalogue_auto_draft', 'seed_create', 'seed_publish_attempt') NOT NULL;

-- CreateTable
CREATE TABLE `StoreCatalogueItem` (
    `id` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NULL,
    `shelf` ENUM('PRODUCTS', 'SUBSCRIPTIONS') NOT NULL DEFAULT 'PRODUCTS',
    `sellingPrice` DECIMAL(15, 2) NULL,
    `priceState` ENUM('FIRM', 'INDICATIVE', 'ON_QUOTATION') NOT NULL DEFAULT 'ON_QUOTATION',
    `availability` ENUM('ORDERABLE', 'QUOTE_ONLY', 'HIDDEN') NOT NULL DEFAULT 'QUOTE_ONLY',
    `specSource` VARCHAR(120) NULL,
    `publicShortDescription` VARCHAR(600) NULL,
    `publicLongDescription` TEXT NULL,
    `storeCategorySlug` VARCHAR(120) NULL,
    `seoTitle` VARCHAR(191) NULL,
    `seoDescription` VARCHAR(320) NULL,
    `productSlug` VARCHAR(140) NULL,
    `searchTerms` VARCHAR(300) NULL,
    `showOnWebsite` BOOLEAN NOT NULL DEFAULT false,
    `draftDisposition` VARCHAR(20) NOT NULL DEFAULT 'in_preparation',
    `ignoreReason` VARCHAR(200) NULL,
    `planName` VARCHAR(191) NULL,
    `publisher` VARCHAR(191) NULL,
    `termOptions` JSON NULL,
    `seatsMin` INTEGER NULL,
    `seatsMax` INTEGER NULL,
    `seatsStep` INTEGER NULL,
    `billingShape` VARCHAR(20) NULL,
    `renewalBehaviour` VARCHAR(300) NULL,
    `publishedAt` DATETIME(3) NULL,
    `everPublished` BOOLEAN NOT NULL DEFAULT false,
    `syncSeq` BIGINT NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `StoreCatalogueItem_itemId_key`(`itemId`),
    UNIQUE INDEX `StoreCatalogueItem_productSlug_key`(`productSlug`),
    INDEX `StoreCatalogueItem_shelf_idx`(`shelf`),
    INDEX `StoreCatalogueItem_publishedAt_idx`(`publishedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCatalogueSpec` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `label` VARCHAR(120) NOT NULL,
    `value` VARCHAR(300) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isHighlight` BOOLEAN NOT NULL DEFAULT false,

    INDEX `StoreCatalogueSpec_catalogueItemId_idx`(`catalogueItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCataloguePhoto` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isPrimary` BOOLEAN NOT NULL DEFAULT false,
    `storageKey` VARCHAR(40) NULL,
    `externalUrl` VARCHAR(600) NULL,
    `mime` VARCHAR(60) NULL,
    `sizeBytes` INTEGER NULL,
    `altText` VARCHAR(300) NULL,
    `caption` VARCHAR(200) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdById` VARCHAR(191) NULL,

    INDEX `StoreCataloguePhoto_catalogueItemId_idx`(`catalogueItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCatalogueFaq` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `question` VARCHAR(300) NOT NULL,
    `answer` TEXT NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,

    INDEX `StoreCatalogueFaq_catalogueItemId_idx`(`catalogueItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCatalogueSlugHistory` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(140) NOT NULL,
    `retiredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `wasPublished` BOOLEAN NOT NULL DEFAULT true,
    `consumedAt` DATETIME(3) NULL,

    INDEX `StoreCatalogueSlugHistory_catalogueItemId_idx`(`catalogueItemId`),
    INDEX `StoreCatalogueSlugHistory_slug_idx`(`slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCatalogueChangeLog` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `syncSeq` BIGINT NOT NULL,
    `lifecycle` VARCHAR(10) NOT NULL,
    `removedReason` VARCHAR(20) NULL,
    `changedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `StoreCatalogueChangeLog_syncSeq_key`(`syncSeq`),
    INDEX `StoreCatalogueChangeLog_catalogueItemId_idx`(`catalogueItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoreCatalogueSyncCounter` (
    `id` VARCHAR(40) NOT NULL,
    `value` BIGINT NOT NULL DEFAULT 0,
    `epoch` VARCHAR(64) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `StoreCatalogueItem` ADD CONSTRAINT `StoreCatalogueItem_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `Item`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoreCatalogueSpec` ADD CONSTRAINT `StoreCatalogueSpec_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoreCataloguePhoto` ADD CONSTRAINT `StoreCataloguePhoto_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoreCatalogueFaq` ADD CONSTRAINT `StoreCatalogueFaq_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoreCatalogueSlugHistory` ADD CONSTRAINT `StoreCatalogueSlugHistory_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoreCatalogueChangeLog` ADD CONSTRAINT `StoreCatalogueChangeLog_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- Seed the singleton sync counter (catalogue plan §3.8): value 0 with its
-- epoch minted in the same step. There is no first-call upsert, so two
-- concurrent first transactions can never race the row's creation.
INSERT INTO `StoreCatalogueSyncCounter` (`id`, `value`, `epoch`) VALUES ('singleton', 0, 'f6bfbe34ded14c0da7c3900511e506a3');
