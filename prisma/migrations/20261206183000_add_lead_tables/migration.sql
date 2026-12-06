-- AlterTable
ALTER TABLE `DocumentSeries` MODIFY `docType` ENUM('QUOTE', 'SALES_ORDER', 'PURCHASE_ORDER', 'RECEIVING_REPORT', 'SUPPLIER_BILL', 'BILLING', 'COLLECTION', 'SUPPLIER_PAYMENT', 'EXPENSE', 'CASH_TRANSFER', 'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'STORE_ORDER', 'LEAD') NOT NULL;

-- AlterTable
ALTER TABLE `DocumentVoid` MODIFY `docType` ENUM('QUOTE', 'SALES_ORDER', 'PURCHASE_ORDER', 'RECEIVING_REPORT', 'SUPPLIER_BILL', 'BILLING', 'COLLECTION', 'SUPPLIER_PAYMENT', 'EXPENSE', 'CASH_TRANSFER', 'SUPPLIER_RETURN', 'CUSTOMER_RETURN', 'STORE_ORDER', 'LEAD') NOT NULL;

-- CreateTable
CREATE TABLE `Lead` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(40) NOT NULL,
    `status` ENUM('RECEIVED', 'IN_REVIEW', 'NEEDS_CLARIFICATION', 'QUOTED', 'CLOSED', 'REJECTED', 'CANCELLED', 'COMPLETED') NOT NULL DEFAULT 'RECEIVED',
    `submissionType` ENUM('RFQ', 'SUPPORT', 'CONTACT') NOT NULL,
    `name` VARCHAR(600) NOT NULL,
    `email` VARCHAR(254) NOT NULL DEFAULT '',
    `phone` VARCHAR(600) NOT NULL DEFAULT '',
    `companyName` VARCHAR(600) NOT NULL DEFAULT '',
    `position` VARCHAR(600) NOT NULL DEFAULT '',
    `businessType` VARCHAR(600) NOT NULL DEFAULT '',
    `procurementType` VARCHAR(600) NOT NULL DEFAULT '',
    `businessAddress` TEXT NOT NULL,
    `tin` VARCHAR(600) NOT NULL DEFAULT '',
    `buyerReference` VARCHAR(600) NOT NULL DEFAULT '',
    `location` VARCHAR(600) NOT NULL DEFAULT '',
    `targetDate` VARCHAR(600) NOT NULL DEFAULT '',
    `budgetRange` VARCHAR(600) NOT NULL DEFAULT '',
    `inquiryType` VARCHAR(600) NOT NULL DEFAULT '',
    `message` TEXT NOT NULL,
    `requirementCount` INTEGER NULL,
    `attachmentName` VARCHAR(600) NULL,
    `attachmentType` VARCHAR(191) NULL,
    `attachmentSizeKb` INTEGER NULL,
    `agreementAcceptedAt` VARCHAR(64) NULL,
    `agreementPolicyVersions` TEXT NULL,
    `sourceSurface` VARCHAR(40) NOT NULL,
    `sourceUrl` TEXT NULL,
    `submitterIp` VARCHAR(64) NULL,
    `userAgent` TEXT NULL,
    `antiSpamJson` JSON NULL,
    `antiSpamState` VARCHAR(40) NOT NULL,
    `payloadJson` JSON NOT NULL,
    `dedupeKey` VARCHAR(191) NOT NULL,
    `possibleDuplicate` BOOLEAN NOT NULL DEFAULT false,
    `matchedCustomerId` VARCHAR(191) NULL,
    `matchedContactId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Lead_number_key`(`number`),
    UNIQUE INDEX `Lead_dedupeKey_key`(`dedupeKey`),
    INDEX `Lead_status_idx`(`status`),
    INDEX `Lead_matchedCustomerId_idx`(`matchedCustomerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `LeadStatusEvent` (
    `id` VARCHAR(191) NOT NULL,
    `leadId` VARCHAR(191) NOT NULL,
    `status` ENUM('RECEIVED', 'IN_REVIEW', 'NEEDS_CLARIFICATION', 'QUOTED', 'CLOSED', 'REJECTED', 'CANCELLED', 'COMPLETED') NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `byUserId` VARCHAR(191) NULL,

    INDEX `LeadStatusEvent_leadId_at_idx`(`leadId`, `at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Lead` ADD CONSTRAINT `Lead_matchedCustomerId_fkey` FOREIGN KEY (`matchedCustomerId`) REFERENCES `Customer`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Lead` ADD CONSTRAINT `Lead_matchedContactId_fkey` FOREIGN KEY (`matchedContactId`) REFERENCES `Contact`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LeadStatusEvent` ADD CONSTRAINT `LeadStatusEvent_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `Lead`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LeadStatusEvent` ADD CONSTRAINT `LeadStatusEvent_byUserId_fkey` FOREIGN KEY (`byUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

