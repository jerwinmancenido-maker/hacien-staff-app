-- Identity composition (full-scope staging plan §4.1, slice P2, H-M1).
-- Additive only: the import batch gains the folded-code snapshot
-- (the scope keys classification computed over), so apply composes
-- identities from the reviewed landscape instead of live state.
-- NULL on batches staged before the snapshot existed; apply falls
-- back to computing the set for those, exactly as before.
ALTER TABLE `PricelistImportBatch` ADD COLUMN `foldedCodeKeys` JSON NULL;
