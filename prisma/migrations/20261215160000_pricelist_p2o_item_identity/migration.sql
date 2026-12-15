-- Slice P2-O (panel M3): an Item carries the composed pricelist
-- identity it was created with, so a record-less Item (a
-- check-price creation, or one whose records a rollback retired)
-- keeps its exact composed identity for future-list matching —
-- composeItemSku's suffixed SKU forms do not reverse into the
-- identity, and re-deriving from the SKU would duplicate the
-- product on its successor list.
ALTER TABLE `Item` ADD COLUMN `pricelistIdentity` JSON NULL;
