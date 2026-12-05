-- Step 5 task 2.1 fix round (finding 1651): ownership fencing for the
-- order-text claim. Additive only: one nullable timestamp column on
-- OrderTextSent, stamped at claim creation and re-stamped on every
-- takeover / release-reclaim. confirm/release match on the exact stamp,
-- so a stale owner cannot flip a claim it no longer holds. Existing
-- rows keep NULL, which the takeover predicate treats as expired.

-- AlterTable
ALTER TABLE `OrderTextSent` ADD COLUMN `claimedAt` DATETIME(3) NULL;
