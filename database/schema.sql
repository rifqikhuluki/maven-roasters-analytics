-- Maven Roasters Analytics — PostgreSQL 15+ target.
-- Safe to execute only in the intended database: this script creates objects and
-- never drops, truncates, or resets existing data. Validate existing objects after.
BEGIN;

DO $version_check$
BEGIN
    IF current_setting('server_version_num')::integer < 150000 THEN
        RAISE EXCEPTION 'PostgreSQL 15 or newer is required; detected %', current_setting('server_version');
    END IF;
END
$version_check$;

CREATE SCHEMA IF NOT EXISTS analytics AUTHORIZATION CURRENT_USER;

CREATE TABLE IF NOT EXISTS analytics.dim_products (
    product_id BIGINT CONSTRAINT pk_dim_products PRIMARY KEY,
    product_category TEXT NOT NULL,
    product_type TEXT NOT NULL,
    product_detail TEXT NOT NULL,
    CONSTRAINT ck_dim_products_positive_id CHECK (product_id > 0),
    CONSTRAINT ck_dim_products_category_normalized CHECK (
        product_category = btrim(product_category, E' \t\n\r\f\v')
        AND product_category ~ '[^[:space:]]'
        AND product_category !~ '^[[:space:]]|[[:space:]]$'
    ),
    CONSTRAINT ck_dim_products_type_normalized CHECK (
        product_type = btrim(product_type, E' \t\n\r\f\v')
        AND product_type ~ '[^[:space:]]'
        AND product_type !~ '^[[:space:]]|[[:space:]]$'
    ),
    CONSTRAINT ck_dim_products_detail_normalized CHECK (
        product_detail = btrim(product_detail, E' \t\n\r\f\v')
        AND product_detail ~ '[^[:space:]]'
        AND product_detail !~ '^[[:space:]]|[[:space:]]$'
    )
);

CREATE TABLE IF NOT EXISTS analytics.dim_stores (
    store_id BIGINT CONSTRAINT pk_dim_stores PRIMARY KEY,
    store_location TEXT NOT NULL,
    CONSTRAINT ck_dim_stores_positive_id CHECK (store_id > 0),
    CONSTRAINT ck_dim_stores_location_normalized CHECK (
        store_location = btrim(store_location, E' \t\n\r\f\v')
        AND store_location ~ '[^[:space:]]'
        AND store_location !~ '^[[:space:]]|[[:space:]]$'
    )
);

CREATE TABLE IF NOT EXISTS analytics.dim_date (
    calendar_date DATE CONSTRAINT pk_dim_date PRIMARY KEY,
    year INTEGER NOT NULL,
    month SMALLINT NOT NULL,
    year_month TEXT NOT NULL,
    quarter SMALLINT NOT NULL,
    week TEXT NOT NULL,
    day_name TEXT NOT NULL,
    day_of_week SMALLINT NOT NULL,
    is_weekend BOOLEAN NOT NULL,
    CONSTRAINT ck_dim_date_finite CHECK (isfinite(calendar_date)),
    CONSTRAINT ck_dim_date_month_range CHECK (month BETWEEN 1 AND 12),
    CONSTRAINT ck_dim_date_quarter_range CHECK (quarter BETWEEN 1 AND 4),
    CONSTRAINT ck_dim_date_weekday_range CHECK (day_of_week BETWEEN 1 AND 7),
    CONSTRAINT ck_dim_date_calendar_consistency CHECK (
        CASE WHEN isfinite(calendar_date) THEN
            year = EXTRACT(YEAR FROM calendar_date)::integer
            AND month = EXTRACT(MONTH FROM calendar_date)::smallint
            AND year_month = lpad(EXTRACT(YEAR FROM calendar_date)::integer::text, 4, '0')
                             || '-' || lpad(EXTRACT(MONTH FROM calendar_date)::integer::text, 2, '0')
            AND quarter = EXTRACT(QUARTER FROM calendar_date)::smallint
            AND week = EXTRACT(ISOYEAR FROM calendar_date)::integer::text
                       || '-W' || lpad(EXTRACT(WEEK FROM calendar_date)::integer::text, 2, '0')
            AND day_of_week = EXTRACT(ISODOW FROM calendar_date)::smallint
            AND day_name = CASE EXTRACT(ISODOW FROM calendar_date)::integer
                WHEN 1 THEN 'Monday'
                WHEN 2 THEN 'Tuesday'
                WHEN 3 THEN 'Wednesday'
                WHEN 4 THEN 'Thursday'
                WHEN 5 THEN 'Friday'
                WHEN 6 THEN 'Saturday'
                WHEN 7 THEN 'Sunday'
            END
            AND is_weekend = (EXTRACT(ISODOW FROM calendar_date)::integer IN (6, 7))
        ELSE FALSE END
    )
);

CREATE TABLE IF NOT EXISTS analytics.dim_time (
    transaction_time TIME(0) WITHOUT TIME ZONE CONSTRAINT pk_dim_time PRIMARY KEY,
    hour SMALLINT NOT NULL,
    time_period TEXT NOT NULL,
    CONSTRAINT ck_dim_time_hour_range CHECK (hour BETWEEN 0 AND 23),
    CONSTRAINT ck_dim_time_period_consistency CHECK (
        hour = EXTRACT(HOUR FROM transaction_time)::smallint
        AND time_period = CASE
            WHEN transaction_time >= TIME '06:00:00' AND transaction_time <= TIME '11:59:59' THEN 'Morning'
            WHEN transaction_time >= TIME '12:00:00' AND transaction_time <= TIME '16:59:59' THEN 'Afternoon'
            WHEN transaction_time >= TIME '17:00:00' AND transaction_time <= TIME '20:59:59' THEN 'Evening'
            ELSE 'Other'
        END
    ),
    CONSTRAINT ck_dim_time_before_next_day CHECK (transaction_time < TIME '24:00:00')
);

CREATE TABLE IF NOT EXISTS analytics.fact_transactions (
    transaction_id BIGINT CONSTRAINT pk_fact_transactions PRIMARY KEY,
    product_id BIGINT NOT NULL,
    store_id BIGINT NOT NULL,
    transaction_date DATE NOT NULL,
    transaction_time TIME(0) WITHOUT TIME ZONE NOT NULL,
    transaction_qty INTEGER NOT NULL,
    unit_price NUMERIC(10, 2) NOT NULL,
    revenue NUMERIC(12, 2) GENERATED ALWAYS AS (transaction_qty * unit_price) STORED NOT NULL,
    CONSTRAINT fk_fact_transactions_product FOREIGN KEY (product_id)
        REFERENCES analytics.dim_products (product_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_fact_transactions_store FOREIGN KEY (store_id)
        REFERENCES analytics.dim_stores (store_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_fact_transactions_date FOREIGN KEY (transaction_date)
        REFERENCES analytics.dim_date (calendar_date) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_fact_transactions_time FOREIGN KEY (transaction_time)
        REFERENCES analytics.dim_time (transaction_time) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT ck_fact_transactions_positive_id CHECK (transaction_id > 0),
    CONSTRAINT ck_fact_transactions_positive_quantity CHECK (transaction_qty > 0),
    CONSTRAINT ck_fact_transactions_valid_price CHECK (unit_price > 0 AND unit_price <> 'NaN'::numeric),
    CONSTRAINT ck_fact_transactions_valid_revenue CHECK (revenue >= 0 AND revenue <> 'NaN'::numeric)
);

COMMENT ON SCHEMA analytics IS 'Maven Roasters Analytics; application data only.';
COMMENT ON TABLE analytics.fact_transactions IS 'One fact row per source transaction_id; revenue is generated from quantity × unit price.';
COMMENT ON COLUMN analytics.fact_transactions.revenue IS 'Stored generated sales revenue; not profit and not an ingestion input.';
COMMENT ON TABLE analytics.dim_time IS 'Observed distinct local transaction times; valid time periods outside PRD bands are Other.';

COMMIT;
