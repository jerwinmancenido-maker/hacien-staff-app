-- Pricelist plan S6 (build item B6): the freshness sweep run log.
-- One row per §5.3 daily sweep run: the failure safeguard reads it
-- (no SUCCESS row for the PHT day by 06:30 alerts, by 08:00 it
-- escalates) and the freshness/review banner reports from it.
-- Additive only: one new private table; no existing table or
-- column is changed. Rollback: rollback.sql in this folder.

-- CreateTable
CREATE TABLE `PricelistSweepRun` (
    `id` VARCHAR(191) NOT NULL,
    `runDate` VARCHAR(10) NOT NULL,
    `trigger` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,
    `triggeredById` VARCHAR(64) NOT NULL,
    `itemsChecked` INTEGER NOT NULL DEFAULT 0,
    `itemsDemoted` INTEGER NOT NULL DEFAULT 0,
    `listsChecked` INTEGER NOT NULL DEFAULT 0,
    `demotions` JSON NULL,
    `alerts` JSON NULL,
    `errors` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `PricelistSweepRun_runDate_idx`(`runDate`),
    INDEX `PricelistSweepRun_status_startedAt_idx`(`status`, `startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
