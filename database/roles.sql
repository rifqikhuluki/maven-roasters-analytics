-- Run as the designated schema administrator/object owner, not an application
-- login. These are NOLOGIN group roles; DB-03 provisions login credentials.
BEGIN;

DO $create_roles$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'maven_ingestion') THEN
        EXECUTE 'CREATE ROLE maven_ingestion NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'maven_dashboard_reader') THEN
        EXECUTE 'CREATE ROLE maven_dashboard_reader NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
    END IF;
END
$create_roles$;

DO $validate_roles$
DECLARE
    role_row RECORD;
BEGIN
    FOR role_row IN
        SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
        FROM pg_catalog.pg_roles
        WHERE rolname IN ('maven_ingestion', 'maven_dashboard_reader')
    LOOP
        IF role_row.rolcanlogin OR role_row.rolsuper OR role_row.rolcreatedb
           OR role_row.rolcreaterole OR role_row.rolreplication OR role_row.rolbypassrls THEN
            RAISE EXCEPTION 'Role % has unsafe attributes; expected NOLOGIN and no elevated privileges', role_row.rolname;
        END IF;
    END LOOP;
END
$validate_roles$;

-- Prevent direct membership from the read role to ingestion group. Credentials
-- must be provisioned separately and dashboard logins must not inherit writers.
REVOKE maven_ingestion FROM maven_dashboard_reader;

REVOKE ALL ON SCHEMA analytics FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA analytics FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA analytics FROM maven_dashboard_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA analytics FROM maven_ingestion;

GRANT USAGE ON SCHEMA analytics TO maven_ingestion, maven_dashboard_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO maven_ingestion, maven_dashboard_reader;

GRANT INSERT ON analytics.dim_products, analytics.dim_stores,
    analytics.dim_date, analytics.dim_time TO maven_ingestion;
GRANT INSERT (
    transaction_id, product_id, store_id, transaction_date,
    transaction_time, transaction_qty, unit_price
) ON analytics.fact_transactions TO maven_ingestion;

-- Keep the dashboard group read-only even if this script is reapplied to an
-- analytics schema that had broad object-level grants before DB-02.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON ALL TABLES IN SCHEMA analytics FROM maven_dashboard_reader;
REVOKE INSERT (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price, revenue),
       UPDATE (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price, revenue),
       REFERENCES (transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price, revenue)
    ON analytics.fact_transactions FROM maven_dashboard_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO maven_dashboard_reader;

-- Defaults apply only to objects created by the current object-creator role.
-- Schema-level defaults cannot cancel separately configured global defaults;
-- validation.sql reports public grants and deployment must use a controlled owner.
ALTER DEFAULT PRIVILEGES IN SCHEMA analytics
    REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA analytics
    GRANT SELECT ON TABLES TO maven_dashboard_reader;

COMMIT;
