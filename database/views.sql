-- PostgreSQL 15+ supports security_invoker views. SELECT against underlying
-- relations is checked using the caller's privileges.
BEGIN;

CREATE OR REPLACE VIEW analytics.v_transactions_enriched
WITH (security_invoker = true)
AS
SELECT
    f.transaction_id,
    f.transaction_date,
    f.transaction_time,
    f.transaction_qty,
    f.store_id,
    s.store_location,
    f.product_id,
    f.unit_price,
    p.product_category,
    p.product_type,
    p.product_detail,
    f.revenue,
    d.year,
    d.month,
    d.year_month,
    d.quarter,
    d.week,
    d.day_name,
    d.day_of_week,
    d.is_weekend,
    tm.hour,
    tm.time_period
FROM analytics.fact_transactions AS f
INNER JOIN analytics.dim_products AS p ON p.product_id = f.product_id
INNER JOIN analytics.dim_stores AS s ON s.store_id = f.store_id
INNER JOIN analytics.dim_date AS d ON d.calendar_date = f.transaction_date
INNER JOIN analytics.dim_time AS tm ON tm.transaction_time = f.transaction_time;

COMMENT ON VIEW analytics.v_transactions_enriched IS 'Dynamic 22-attribute analytical projection; one view row per fact transaction.';

COMMIT;
