-- Run only against an empty disposable PostgreSQL 15+ database after schema,
-- indexes, views, and roles scripts. Always rolls back all synthetic records.
-- Example: psql -X -v ON_ERROR_STOP=1 -f database/tests/schema_tests.sql "$DB02_TEST_URL"
BEGIN;

DO $test_role$
BEGIN
    IF current_setting('server_version_num')::integer < 150000 THEN
        RAISE EXCEPTION 'schema_tests.sql requires PostgreSQL 15+';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
       AND (NOT pg_catalog.pg_has_role(current_user, 'maven_dashboard_reader', 'MEMBER')
            OR NOT pg_catalog.pg_has_role(current_user, 'maven_ingestion', 'MEMBER')) THEN
        RAISE EXCEPTION 'Run isolated role tests as a superuser or user allowed to SET ROLE to both project group roles';
    END IF;
END
$test_role$;

CREATE OR REPLACE FUNCTION pg_temp.assert_rejected(
    statement_text TEXT,
    expected_sqlstate TEXT,
    test_label TEXT
) RETURNS VOID
LANGUAGE plpgsql
AS $assert_rejected$
DECLARE
    actual_sqlstate TEXT;
BEGIN
    BEGIN
        EXECUTE statement_text;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS actual_sqlstate = RETURNED_SQLSTATE;
        IF actual_sqlstate = expected_sqlstate THEN
            RETURN;
        END IF;
        RAISE EXCEPTION 'Test % failed: expected SQLSTATE %, got %', test_label, expected_sqlstate, actual_sqlstate
            USING ERRCODE = 'P0001';
    END;
    RAISE EXCEPTION 'Test % failed: statement unexpectedly succeeded; expected SQLSTATE %', test_label, expected_sqlstate
        USING ERRCODE = 'P0001';
END
$assert_rejected$;
GRANT USAGE ON SCHEMA pg_temp TO maven_dashboard_reader, maven_ingestion;
GRANT EXECUTE ON FUNCTION pg_temp.assert_rejected(TEXT, TEXT, TEXT) TO maven_dashboard_reader, maven_ingestion;

-- Positive dimensions include new keys, leap day, ISO week-year rollover, and
-- observed values beyond historical initial time bands.
INSERT INTO analytics.dim_products (product_id, product_category, product_type, product_detail)
VALUES (900000001, 'Synthetic Category', 'Synthetic Type', 'Synthetic Product');
INSERT INTO analytics.dim_stores (store_id, store_location)
VALUES (900000001, 'Synthetic Store');

INSERT INTO analytics.dim_date (
    calendar_date, year, month, year_month, quarter, week, day_name, day_of_week, is_weekend
)
SELECT d,
       EXTRACT(YEAR FROM d)::integer,
       EXTRACT(MONTH FROM d)::smallint,
       lpad(EXTRACT(YEAR FROM d)::integer::text, 4, '0') || '-' || lpad(EXTRACT(MONTH FROM d)::integer::text, 2, '0'),
       EXTRACT(QUARTER FROM d)::smallint,
       EXTRACT(ISOYEAR FROM d)::integer::text || '-W' || lpad(EXTRACT(WEEK FROM d)::integer::text, 2, '0'),
       CASE EXTRACT(ISODOW FROM d)::integer
           WHEN 1 THEN 'Monday' WHEN 2 THEN 'Tuesday' WHEN 3 THEN 'Wednesday'
           WHEN 4 THEN 'Thursday' WHEN 5 THEN 'Friday' WHEN 6 THEN 'Saturday' WHEN 7 THEN 'Sunday'
       END,
       EXTRACT(ISODOW FROM d)::smallint,
       EXTRACT(ISODOW FROM d)::integer IN (6, 7)
FROM (VALUES (DATE '2024-02-29'), (DATE '2021-01-01')) AS dates(d);

INSERT INTO analytics.dim_time (transaction_time, hour, time_period)
VALUES
    (TIME '00:00:00', 0, 'Other'),
    (TIME '05:59:59', 5, 'Other'),
    (TIME '06:00:00', 6, 'Morning'),
    (TIME '11:59:59', 11, 'Morning'),
    (TIME '12:00:00', 12, 'Afternoon'),
    (TIME '16:59:59', 16, 'Afternoon'),
    (TIME '17:00:00', 17, 'Evening'),
    (TIME '20:59:59', 20, 'Evening'),
    (TIME '21:00:00', 21, 'Other'),
    (TIME '23:59:59', 23, 'Other');

-- Original ID gaps are permitted. Two records identical except for ID are
-- both retained, and a second price for the same product is valid.
INSERT INTO analytics.fact_transactions (
    transaction_id, product_id, store_id, transaction_date, transaction_time,
    transaction_qty, unit_price
) VALUES
    (900000001, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 2, 1.25),
    (900000003, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 2, 1.25),
    (900000007, 900000001, 900000001, DATE '2021-01-01', TIME '21:00:00', 2, 1.50);

DO $positive_assertions$
DECLARE
    actual_count BIGINT;
BEGIN
    SELECT count(*) INTO actual_count FROM analytics.fact_transactions;
    IF actual_count <> 3 THEN RAISE EXCEPTION 'Expected 3 retained source-grain facts, got %', actual_count; END IF;
    IF (SELECT sum(revenue) FROM analytics.fact_transactions) <> 8.00::numeric THEN
        RAISE EXCEPTION 'Generated revenue must equal USD 8.00';
    END IF;
    IF (SELECT count(*) FROM analytics.v_transactions_enriched) <> 3 THEN
        RAISE EXCEPTION 'Enriched view must return one row per fact';
    END IF;
    IF (SELECT week FROM analytics.v_transactions_enriched WHERE transaction_id = 900000007) <> '2020-W53' THEN
        RAISE EXCEPTION '2021-01-01 must belong to ISO week-year 2020-W53';
    END IF;
    IF (SELECT day_name FROM analytics.v_transactions_enriched WHERE transaction_id = 900000001) <> 'Thursday'
       OR (SELECT is_weekend FROM analytics.v_transactions_enriched WHERE transaction_id = 900000001) IS DISTINCT FROM FALSE THEN
        RAISE EXCEPTION '2024-02-29 date features are incorrect';
    END IF;
    IF (SELECT time_period FROM analytics.v_transactions_enriched WHERE transaction_id = 900000001) <> 'Other' THEN
        RAISE EXCEPTION 'Out-of-band valid time must map to Other';
    END IF;
    IF (SELECT count(DISTINCT unit_price) FROM analytics.fact_transactions WHERE product_id = 900000001) <> 2 THEN
        RAISE EXCEPTION 'Per-transaction price variation must be retained';
    END IF;
END
$positive_assertions$;

-- Constraint tests assert the specific expected SQLSTATE. A different SQL error
-- is a test failure rather than a false pass.
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_products VALUES (900000001, 'Duplicate', 'Type', 'Detail')$$,
    '23505', 'duplicate product primary key');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_products VALUES (900000002, NULL, 'Type', 'Detail')$$,
    '23502', 'product required value');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_products VALUES (900000002, '', 'Type', 'Detail')$$,
    '23514', 'empty product text');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_products VALUES (900000002, '   ', 'Type', 'Detail')$$,
    '23514', 'whitespace-only product text');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_stores VALUES (900000002, E'\t  ')$$,
    '23514', 'whitespace-only store text');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_products VALUES (-1, 'Category', 'Type', 'Detail')$$,
    '23514', 'non-positive product ID');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_stores VALUES (-1, 'Store')$$,
    '23514', 'non-positive store ID');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_date VALUES (DATE '2024-03-01', 2024, 2, '2024-03', 1, '2024-W09', 'Friday', 5, FALSE)$$,
    '23514', 'inconsistent calendar attributes');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_date VALUES (DATE 'infinity', 0, 1, '0000-01', 1, '0000-W01', 'Monday', 1, FALSE)$$,
    '23514', 'non-finite calendar date');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_date VALUES (DATE '2024-03-01', 2024, 3, '2024-03', 1, '2024-W10', 'Friday', 5, FALSE)$$,
    '23514', 'invalid ISO week-year feature');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_time VALUES (TIME '24:00:00', 24, 'Other')$$,
    '23514', '24:00:00 rejected');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_time VALUES (TIME '21:00:01', 20, 'Other')$$,
    '23514', 'invalid hour');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_time VALUES (TIME '21:00:01', 21, 'Evening')$$,
    '23514', 'invalid time period for time');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.dim_time VALUES (TIME '22:00:00', 22, 'Outside initial time bands')$$,
    '23514', 'unsupported period label');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000001, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00)$$,
    '23505', 'duplicate transaction ID');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (-1, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00)$$,
    '23514', 'non-positive transaction ID');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 990000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00)$$,
    '23503', 'unknown product FK');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 990000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00)$$,
    '23503', 'unknown store FK');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-28', TIME '00:00:00', 1, 1.00)$$,
    '23503', 'unknown date FK');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:01', 1, 1.00)$$,
    '23503', 'unknown time FK');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 0, 1.00)$$,
    '23514', 'zero quantity');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', -1, 1.00)$$,
    '23514', 'negative quantity');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 0.00)$$,
    '23514', 'zero unit price');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, -1.00)$$,
    '23514', 'negative unit price');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 'NaN')$$,
    '23514', 'NaN unit price');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 'Infinity')$$,
    '22003', 'infinite unit price exceeds finite typmod');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 2147483647, 99999999.99)$$,
    '22003', 'generated revenue overflow');
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price, revenue) VALUES (900000009, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00, 1.00)$$,
    '428C9', 'manual generated revenue insertion');
SELECT pg_temp.assert_rejected(
    $$DELETE FROM analytics.dim_products WHERE product_id = 900000001$$,
    '23503', 'restrict deletion of referenced product');
SELECT pg_temp.assert_rejected(
    $$UPDATE analytics.dim_stores SET store_id = 900000002 WHERE store_id = 900000001$$,
    '23503', 'restrict update of referenced store key');

-- NUMERIC(10,2) rounds excess scale before CHECK evaluation. This statement is
-- expected to succeed after coercion and documents why ingestion must validate
-- source precision before binding/casting to the target type.
INSERT INTO analytics.fact_transactions (
    transaction_id, product_id, store_id, transaction_date, transaction_time,
    transaction_qty, unit_price
) VALUES (900000011, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.005);
DO $scale_coercion_note$
BEGIN
    IF (SELECT unit_price FROM analytics.fact_transactions WHERE transaction_id = 900000011) <> 1.01::numeric THEN
        RAISE EXCEPTION 'Expected NUMERIC(10,2) to round 1.005 to 1.01 before CHECK evaluation';
    END IF;
END
$scale_coercion_note$;

-- Actual role switching and statements test effective permissions, not just
-- grants catalog metadata. Test session needs authority to SET ROLE.
SET LOCAL ROLE maven_dashboard_reader;
SELECT count(*) FROM analytics.v_transactions_enriched;
SELECT pg_temp.assert_rejected(
    $$INSERT INTO analytics.fact_transactions (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price) VALUES (900000013, 900000001, 900000001, DATE '2024-02-29', TIME '00:00:00', 1, 1.00)$$,
    '42501', 'dashboard INSERT denied');
SELECT pg_temp.assert_rejected(
    $$UPDATE analytics.fact_transactions SET transaction_qty = 3 WHERE transaction_id = 900000001$$,
    '42501', 'dashboard UPDATE denied');
SELECT pg_temp.assert_rejected(
    $$DELETE FROM analytics.fact_transactions WHERE transaction_id = 900000001$$,
    '42501', 'dashboard DELETE denied');
SELECT pg_temp.assert_rejected(
    $$TRUNCATE analytics.fact_transactions$$,
    '42501', 'dashboard TRUNCATE denied');
SELECT pg_temp.assert_rejected(
    $$CREATE TABLE analytics.db02_forbidden_table (id integer)$$,
    '42501', 'dashboard CREATE denied');
SELECT pg_temp.assert_rejected(
    $$ALTER TABLE analytics.dim_products ADD COLUMN forbidden_column integer$$,
    '42501', 'dashboard ALTER denied');
RESET ROLE;

SET LOCAL ROLE maven_ingestion;
INSERT INTO analytics.dim_products (product_id, product_category, product_type, product_detail)
VALUES (900000005, 'New Category', 'New Type', 'New Product');
INSERT INTO analytics.dim_stores (store_id, store_location)
VALUES (900000005, 'New Store');
INSERT INTO analytics.dim_date (
    calendar_date, year, month, year_month, quarter, week, day_name, day_of_week, is_weekend
) VALUES (DATE '2025-01-01', 2025, 1, '2025-01', 1, '2025-W01', 'Wednesday', 3, FALSE);
INSERT INTO analytics.dim_time (transaction_time, hour, time_period)
VALUES (TIME '23:00:00', 23, 'Other');
INSERT INTO analytics.fact_transactions (
    transaction_id, product_id, store_id, transaction_date, transaction_time,
    transaction_qty, unit_price
) VALUES (900000013, 900000005, 900000005, DATE '2025-01-01', TIME '23:00:00', 1, 2.00);
DO $ingestion_read_assertion$
BEGIN
    IF (SELECT revenue FROM analytics.v_transactions_enriched WHERE transaction_id = 900000013) <> 2.00::numeric THEN
        RAISE EXCEPTION 'Ingestion role must read the enriched analytical view';
    END IF;
END
$ingestion_read_assertion$;
SELECT pg_temp.assert_rejected(
    $$UPDATE analytics.fact_transactions SET transaction_qty = 3 WHERE transaction_id = 900000013$$,
    '42501', 'ingestion UPDATE denied');
SELECT pg_temp.assert_rejected(
    $$DELETE FROM analytics.fact_transactions WHERE transaction_id = 900000013$$,
    '42501', 'ingestion DELETE denied');
SELECT pg_temp.assert_rejected(
    $$TRUNCATE analytics.fact_transactions$$,
    '42501', 'ingestion TRUNCATE denied');
SELECT pg_temp.assert_rejected(
    $$CREATE TABLE analytics.db02_forbidden_ingestion_table (id integer)$$,
    '42501', 'ingestion DDL denied');
RESET ROLE;

-- All test rows and the helper function are discarded, whether tests passed or
-- this transaction is aborted by psql on the first failed assertion.
ROLLBACK;
