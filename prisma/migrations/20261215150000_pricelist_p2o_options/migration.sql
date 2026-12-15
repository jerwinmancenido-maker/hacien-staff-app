-- Option records (full-scope staging plan §8 step 5 Phase B + §7.4,
-- slice P2-O). Additive only:
-- - Item gains the option flag the §8 matching fence reads (an
--   option-flagged Item is ineligible as a standalone attach target
--   while remaining matchable by future option rows).
-- - PricelistImportRow gains the stored option-row fact, derived at
--   staging from the sheet's layout profile exactly like rowClass /
--   configKey, so re-classification and apply read the stored fact.
-- - ItemOptionLink is the option → unit compatibility link record;
--   links are voided (never deleted) by the owning batch's rollback.
ALTER TABLE `Item` ADD COLUMN `isOption` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `PricelistImportRow` ADD COLUMN `optionAttach` BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE `ItemOptionLink` (
  `id` VARCHAR(191) NOT NULL,
  `optionItemId` VARCHAR(191) NOT NULL,
  `unitItemId` VARCHAR(191) NOT NULL,
  `batchId` VARCHAR(191) NOT NULL,
  `note` TEXT NULL,
  `voidedAt` DATETIME(3) NULL,
  `voidedById` VARCHAR(64) NULL,
  `createdById` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,

  INDEX `ItemOptionLink_optionItemId_idx`(`optionItemId`),
  INDEX `ItemOptionLink_unitItemId_idx`(`unitItemId`),
  INDEX `ItemOptionLink_batchId_idx`(`batchId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `ItemOptionLink` ADD CONSTRAINT `ItemOptionLink_optionItemId_fkey` FOREIGN KEY (`optionItemId`) REFERENCES `Item`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ItemOptionLink` ADD CONSTRAINT `ItemOptionLink_unitItemId_fkey` FOREIGN KEY (`unitItemId`) REFERENCES `Item`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ItemOptionLink` ADD CONSTRAINT `ItemOptionLink_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `PricelistImportBatch`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
