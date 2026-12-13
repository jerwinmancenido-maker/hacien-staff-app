-- Pricelist hash-guard amendment (SETTLED rev 15, 2026-12-13) — the
-- §3.1.1(c) same-hash guard rescoped to the SELECTION KEY, plus the
-- selection-lineage layer (§4/§5 of the amendment).
--
-- Additive in shape: two new private tables (PricelistLineage,
-- PricelistLineageRedirect), six new columns on PricelistImportBatch
-- (all defaulted or nullable), one index swap: the single-column
-- unique on sourceFileHash from 20261213180000_pricelist_b2_fixround
-- is replaced by the composite unique over the selection key
-- (sourceFileHash, sheetIdentity, headerRow). The composite is
-- strictly weaker than the single-column unique it replaces, so no
-- existing row can collide under it, backfilled or not.
--
-- Backfill (§5 item 3): the selection is recovered from each batch's
-- CREATE AUDIT — after.sheetName (the resolved workbook name) and
-- after.headerRow — NEVER after.sheet, which may hold a 1-based
-- position and would poison both key and lineage. A batch whose
-- selection cannot be recovered keeps the defaults (sheet identity
-- "", header row 1) and joins, per (supplier, brand), the legacy
-- lineage (label "", system-assigned — the identity CSV batches
-- carry). The lineage label backfills to the recovered sheet
-- identity.
-- Rollback: rollback.sql in this folder.

-- CreateTable
CREATE TABLE `PricelistLineage` (
    `id` VARCHAR(191) NOT NULL,
    `supplierCode` VARCHAR(60) NOT NULL,
    `vendorBrand` VARCHAR(120) NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `retiredAt` DATETIME(3) NULL,
    `retiredById` VARCHAR(64) NULL,
    `mergedAwayAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PricelistLineage_supplierCode_vendorBrand_label_key`(`supplierCode`, `vendorBrand`, `label`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PricelistLineageRedirect` (
    `id` VARCHAR(191) NOT NULL,
    `supplierCode` VARCHAR(60) NOT NULL,
    `vendorBrand` VARCHAR(120) NOT NULL,
    `sourceLabel` VARCHAR(191) NOT NULL,
    `targetLabel` VARCHAR(191) NOT NULL,
    `createdById` VARCHAR(64) NOT NULL,
    `voidedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PricelistLineageRedirect_supplierCode_vendorBrand_sourceLabe_key`(`supplierCode`, `vendorBrand`, `sourceLabel`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable: the selection + lineage + snapshot columns.
ALTER TABLE `PricelistImportBatch` ADD COLUMN `sheetIdentity` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `headerRow` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `lineageLabel` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `classificationPredecessorId` VARCHAR(64) NULL,
    ADD COLUMN `classificationBaseline` JSON NULL,
    ADD COLUMN `classificationStale` BOOLEAN NOT NULL DEFAULT false;

-- Backfill the selection from the create audits (see header). The
-- earliest create audit per batch is authoritative; after.sheet is
-- never read.
UPDATE `PricelistImportBatch` b
SET b.`sheetIdentity` = COALESCE((
      SELECT JSON_UNQUOTE(JSON_EXTRACT(a.`after`, '$.sheetName'))
      FROM `AuditLog` a
      WHERE a.`entityType` = 'PricelistImportBatch'
        AND a.`entityId` = b.`id`
        AND a.`action` = 'create'
      ORDER BY a.`at` ASC, a.`id` ASC
      LIMIT 1
    ), ''),
    b.`headerRow` = COALESCE((
      SELECT CAST(JSON_EXTRACT(a.`after`, '$.headerRow') AS UNSIGNED)
      FROM `AuditLog` a
      WHERE a.`entityType` = 'PricelistImportBatch'
        AND a.`entityId` = b.`id`
        AND a.`action` = 'create'
      ORDER BY a.`at` ASC, a.`id` ASC
      LIMIT 1
    ), 1);

-- The lineage label backfills to the recovered sheet identity (§5
-- item 3); the legacy pool keeps "".
UPDATE `PricelistImportBatch` SET `lineageLabel` = `sheetIdentity`;

-- Index swap: single-column unique -> the composite selection key.
DROP INDEX `PricelistImportBatch_sourceFileHash_key` ON `PricelistImportBatch`;
CREATE UNIQUE INDEX `PricelistImportBatch_sourceFileHash_sheetIdentity_headerRow_key` ON `PricelistImportBatch`(`sourceFileHash`, `sheetIdentity`, `headerRow`);
