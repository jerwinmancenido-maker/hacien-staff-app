-- Rollback for 20261213210000_pricelist_b6_sweep_run: drops the
-- sweep run log. The sweep's code must be reverted first (it reads
-- and writes this table on every run and status read); run history
-- is lost with the table.
DROP TABLE `PricelistSweepRun`;
