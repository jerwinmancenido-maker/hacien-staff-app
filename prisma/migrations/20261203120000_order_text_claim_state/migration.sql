-- Step 5 task 2.1 (finding 1651): claim-first order-text dedup.
-- Additive only: one new column on OrderTextSent. Existing rows take the
-- default 'sent', which preserves their meaning — before this change a
-- row existed only after a successful send. New sends write 'claimed'
-- before the provider call, then 'sent' on success or 'released' on
-- failure (this app never hard-deletes, so a claim is released by state).

-- AlterTable
ALTER TABLE `OrderTextSent` ADD COLUMN `state` VARCHAR(20) NOT NULL DEFAULT 'sent';
