-- Candidate B-tree indexes from DB-01. Primary-key indexes are automatic and
-- intentionally not duplicated here. Review plans and write cost after loading.
BEGIN;

-- Replaces the standalone transaction_date candidate with a date-leading index
-- that also supports stable date/time/ID ordering and date-range prefix scans.
CREATE INDEX IF NOT EXISTS idx_fact_transactions_date_time_id
    ON analytics.fact_transactions USING btree (transaction_date, transaction_time, transaction_id);

CREATE INDEX IF NOT EXISTS idx_fact_transactions_store_date
    ON analytics.fact_transactions USING btree (store_id, transaction_date);

CREATE INDEX IF NOT EXISTS idx_fact_transactions_product_date
    ON analytics.fact_transactions USING btree (product_id, transaction_date);

CREATE INDEX IF NOT EXISTS idx_fact_transactions_time
    ON analytics.fact_transactions USING btree (transaction_time);

COMMIT;
