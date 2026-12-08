-- AlterTable
ALTER TABLE `StoreCatalogueSyncCounter` ADD COLUMN `floorSeq` BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `StoreCatalogueChange` (
    `id` VARCHAR(191) NOT NULL,
    `catalogueItemId` VARCHAR(191) NOT NULL,
    `syncSeq` BIGINT NOT NULL,
    `served` BOOLEAN NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `StoreCatalogueChange_catalogueItemId_idx`(`catalogueItemId`),
    INDEX `StoreCatalogueChange_syncSeq_idx`(`syncSeq`),
    UNIQUE INDEX `StoreCatalogueChange_catalogueItemId_syncSeq_key`(`catalogueItemId`, `syncSeq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `StoreCatalogueChange` ADD CONSTRAINT `StoreCatalogueChange_catalogueItemId_fkey` FOREIGN KEY (`catalogueItemId`) REFERENCES `StoreCatalogueItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill (sync plan §3.2): every pre-existing catalogue entry gets one
-- change row at its current syncSeq stating its current served state, so
-- the feed's membership-at-position answers are defined from the moment
-- the endpoint first serves. No cursor predates this migration (the
-- endpoint is new), and the first pulls are full syncs, so a one-row
-- baseline per entry is exact for every cursor the endpoint will mint.
INSERT INTO `StoreCatalogueChange` (`id`, `catalogueItemId`, `syncSeq`, `served`, `at`)
SELECT UUID(), c.`id`, c.`syncSeq`,
       (c.`publishedAt` IS NOT NULL AND c.`availability` <> 'HIDDEN' AND (c.`itemId` IS NULL OR i.`active` = 1)),
       c.`updatedAt`
FROM `StoreCatalogueItem` c
LEFT JOIN `Item` i ON i.`id` = c.`itemId`;
