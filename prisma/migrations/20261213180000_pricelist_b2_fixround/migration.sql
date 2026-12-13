-- Pricelist S2 fix round (scenario-hunt Majors, PR #567): the
-- §3.1.1(c) same-hash guarantee moves into the database, and staged
-- rows record whether the Item they matched was active.

-- The staging service's findFirst refusal stays as the friendly fast
-- path; this unique index is the backstop that makes the refusal hold
-- under concurrency (3 simultaneous stagings of one file all landed
-- STAGED batches without it). The plan states the same-hash refusal
-- with no status carve-out, so the constraint is unconditional.
DROP INDEX `PricelistImportBatch_sourceFileHash_idx` ON `PricelistImportBatch`;
CREATE UNIQUE INDEX `PricelistImportBatch_sourceFileHash_key` ON `PricelistImportBatch`(`sourceFileHash`);

-- §3.1.1(a)(4) matching runs against ALL Items, active or not; the
-- staged row now carries the matched Item's active state so an
-- inactive match is visible as inactive (hunt Minor 4).
ALTER TABLE `PricelistImportRow` ADD COLUMN `matchedItemActive` BOOLEAN NULL;
