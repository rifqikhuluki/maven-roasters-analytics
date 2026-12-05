-- Structural validation is intended to run after schema.sql, indexes.sql,
-- views.sql, and roles.sql. Empty fact/dimension tables are valid.
-- Post-ingestion checks below are dynamic and contain no historical row limits.

SELECT current_setting('server_version') AS postgresql_version,
       current_schema() AS current_schema,
       EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'analytics') AS analytics_schema_exists;

DO $schema_presence$
DECLARE
    missing_objects TEXT;
    actual_columns INTEGER;
BEGIN
    IF current_setting('server_version_num')::INTEGER < 150000 THEN
        RAISE EXCEPTION 'Compatibility target PostgreSQL 15+ not met: %', current_setting('server_version');
    END IF;
    SELECT string_agg(expected.object_name, ', ')
      INTO missing_objects
      FROM (VALUES
          ('dim_products'), ('dim_stores'), ('dim_date'), ('dim_time'), ('fact_transactions')
      ) AS expected(object_name)
     WHERE to_regclass(format('analytics.%I', expected.object_name)) IS NULL;
    IF missing_objects IS NOT NULL THEN
        RAISE EXCEPTION 'Missing base tables in analytics schema: %', missing_objects;
    END IF;
    IF to_regclass('analytics.v_transactions_enriched') IS NULL THEN
        RAISE EXCEPTION 'Missing analytics.v_transactions_enriched';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'analytics' AND c.relname = 'v_transactions_enriched'
          AND c.relkind = 'v' AND c.reloptions @> ARRAY['security_invoker=true']
    ) THEN
        RAISE EXCEPTION 'Enriched view is missing security_invoker=true';
    END IF;
    SELECT count(*) INTO actual_columns
      FROM information_schema.columns
     WHERE table_schema = 'analytics'
       AND table_name IN ('dim_products', 'dim_stores', 'dim_date', 'dim_time', 'fact_transactions');
    IF actual_columns <> 26 THEN
        RAISE EXCEPTION 'Expected 26 base-table columns, found %; possible schema drift', actual_columns;
    END IF;
    SELECT count(*) INTO actual_columns
      FROM information_schema.columns
     WHERE table_schema = 'analytics' AND table_name = 'v_transactions_enriched';
    IF actual_columns <> 22 THEN
        RAISE EXCEPTION 'Expected 22 view columns, found %', actual_columns;
    END IF;
    IF EXISTS (
        WITH expected(ordinal_position, column_name) AS (VALUES
            (1,'transaction_id'),(2,'transaction_date'),(3,'transaction_time'),(4,'transaction_qty'),
            (5,'store_id'),(6,'store_location'),(7,'product_id'),(8,'unit_price'),
            (9,'product_category'),(10,'product_type'),(11,'product_detail'),(12,'revenue'),
            (13,'year'),(14,'month'),(15,'year_month'),(16,'quarter'),(17,'week'),
            (18,'day_name'),(19,'day_of_week'),(20,'is_weekend'),(21,'hour'),(22,'time_period')
        ), actual AS (
            SELECT ordinal_position::integer, column_name
              FROM information_schema.columns
             WHERE table_schema = 'analytics' AND table_name = 'v_transactions_enriched'
        )
        SELECT 1 FROM (
            (SELECT * FROM expected EXCEPT SELECT * FROM actual)
            UNION ALL
            (SELECT * FROM actual EXCEPT SELECT * FROM expected)
        ) AS difference
    ) THEN
        RAISE EXCEPTION 'Enriched view columns or ordinal order drifted from the 22-column contract';
    END IF;
END
$schema_presence$;

-- Exact column names, types, typmods and required nullability detect drift.
WITH expected(table_name, column_name, data_type, is_nullable, numeric_precision, numeric_scale, datetime_precision) AS (
    VALUES
      ('dim_products','product_id','bigint','NO',NULL::INTEGER,NULL::INTEGER,NULL::INTEGER),
      ('dim_products','product_category','text','NO',NULL,NULL,NULL),
      ('dim_products','product_type','text','NO',NULL,NULL,NULL),
      ('dim_products','product_detail','text','NO',NULL,NULL,NULL),
      ('dim_stores','store_id','bigint','NO',NULL,NULL,NULL),
      ('dim_stores','store_location','text','NO',NULL,NULL,NULL),
      ('dim_date','calendar_date','date','NO',NULL,NULL,NULL),
      ('dim_date','year','integer','NO',NULL,NULL,NULL),
      ('dim_date','month','smallint','NO',NULL,NULL,NULL),
      ('dim_date','year_month','text','NO',NULL,NULL,NULL),
      ('dim_date','quarter','smallint','NO',NULL,NULL,NULL),
      ('dim_date','week','text','NO',NULL,NULL,NULL),
      ('dim_date','day_name','text','NO',NULL,NULL,NULL),
      ('dim_date','day_of_week','smallint','NO',NULL,NULL,NULL),
      ('dim_date','is_weekend','boolean','NO',NULL,NULL,NULL),
      ('dim_time','transaction_time','time without time zone','NO',NULL,NULL,0),
      ('dim_time','hour','smallint','NO',NULL,NULL,NULL),
      ('dim_time','time_period','text','NO',NULL,NULL,NULL),
      ('fact_transactions','transaction_id','bigint','NO',NULL,NULL,NULL),
      ('fact_transactions','product_id','bigint','NO',NULL,NULL,NULL),
      ('fact_transactions','store_id','bigint','NO',NULL,NULL,NULL),
      ('fact_transactions','transaction_date','date','NO',NULL,NULL,NULL),
      ('fact_transactions','transaction_time','time without time zone','NO',NULL,NULL,0),
      ('fact_transactions','transaction_qty','integer','NO',NULL,NULL,NULL),
      ('fact_transactions','unit_price','numeric','NO',10,2,NULL),
      ('fact_transactions','revenue','numeric','NO',12,2,NULL)
), actual AS (
    SELECT table_name, column_name, data_type, is_nullable, numeric_precision, numeric_scale, datetime_precision
      FROM information_schema.columns
     WHERE table_schema = 'analytics'
       AND table_name IN ('dim_products','dim_stores','dim_date','dim_time','fact_transactions')
)
SELECT 'COLUMN_SCHEMA' AS validation_group,
       NOT EXISTS ((SELECT * FROM expected EXCEPT SELECT * FROM actual)
                   UNION ALL
                   (SELECT * FROM actual EXCEPT SELECT * FROM expected)) AS passed,
       (SELECT count(*) FROM expected) AS expected_columns,
       (SELECT count(*) FROM actual) AS actual_columns;

DO $constraints_and_generation$
DECLARE
    item RECORD;
    generated_expression TEXT;
    required_check_count INTEGER;
BEGIN
    FOR item IN
        SELECT * FROM (VALUES
            ('dim_products','pk_dim_products','p'),
            ('dim_stores','pk_dim_stores','p'),
            ('dim_date','pk_dim_date','p'),
            ('dim_time','pk_dim_time','p'),
            ('fact_transactions','pk_fact_transactions','p'),
            ('fact_transactions','fk_fact_transactions_product','f'),
            ('fact_transactions','fk_fact_transactions_store','f'),
            ('fact_transactions','fk_fact_transactions_date','f'),
            ('fact_transactions','fk_fact_transactions_time','f'),
            ('fact_transactions','ck_fact_transactions_positive_quantity','c'),
            ('fact_transactions','ck_fact_transactions_valid_price','c'),
            ('fact_transactions','ck_fact_transactions_valid_revenue','c'),
            ('dim_products','ck_dim_products_positive_id','c'),
            ('dim_products','ck_dim_products_category_normalized','c'),
            ('dim_products','ck_dim_products_type_normalized','c'),
            ('dim_products','ck_dim_products_detail_normalized','c'),
            ('dim_stores','ck_dim_stores_positive_id','c'),
            ('dim_stores','ck_dim_stores_location_normalized','c'),
            ('dim_date','ck_dim_date_finite','c'),
            ('dim_date','ck_dim_date_month_range','c'),
            ('dim_date','ck_dim_date_quarter_range','c'),
            ('dim_date','ck_dim_date_weekday_range','c'),
            ('dim_date','ck_dim_date_calendar_consistency','c'),
            ('dim_time','ck_dim_time_hour_range','c'),
            ('dim_time','ck_dim_time_period_consistency','c'),
            ('dim_time','ck_dim_time_before_next_day','c'),
            ('fact_transactions','ck_fact_transactions_positive_id','c')
        ) AS required(table_name, constraint_name, constraint_type)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint c
            JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
            WHERE n.nspname = 'analytics' AND t.relname = item.table_name
              AND c.conname = item.constraint_name AND c.contype = item.constraint_type
              AND c.convalidated
        ) THEN
            RAISE EXCEPTION 'Missing, unvalidated, or mismatched constraint %.%', item.table_name, item.constraint_name;
        END IF;
    END LOOP;

    IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint c
        JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'analytics' AND c.contype = 'f'
          AND (c.confdeltype NOT IN ('a','r') OR c.confupdtype NOT IN ('a','r'))
    ) THEN
        RAISE EXCEPTION 'A fact foreign key has a cascading or unsupported referential action';
    END IF;

    SELECT a.attgenerated, pg_catalog.pg_get_expr(d.adbin, d.adrelid)
      INTO item
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class t ON t.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE n.nspname = 'analytics' AND t.relname = 'fact_transactions' AND a.attname = 'revenue';
    generated_expression := item.pg_get_expr;
    IF item.attgenerated <> 's'
       OR position('transaction_qty' IN generated_expression) = 0
       OR position('unit_price' IN generated_expression) = 0 THEN
        RAISE EXCEPTION 'revenue must be a stored generated expression from transaction_qty and unit_price; found %', generated_expression;
    END IF;

    SELECT count(*) INTO required_check_count
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'analytics' AND c.contype = 'c' AND c.convalidated;
    IF required_check_count <> 18 THEN
        RAISE EXCEPTION 'Expected 18 validated named CHECK constraints; found %', required_check_count;
    END IF;
END
$constraints_and_generation$;

-- Candidate index definitions and role state are returned for review; later
-- blocks fail if required index or least-privilege expectations are missing.
SELECT indexname, indexdef
  FROM pg_catalog.pg_indexes
 WHERE schemaname = 'analytics'
 ORDER BY indexname;

DO $indexes_and_roles$
DECLARE
    item RECORD;
    actual_definition TEXT;
BEGIN
    FOR item IN SELECT * FROM (VALUES
        ('idx_fact_transactions_date_time_id', '(transaction_date, transaction_time, transaction_id)'),
        ('idx_fact_transactions_store_date', '(store_id, transaction_date)'),
        ('idx_fact_transactions_product_date', '(product_id, transaction_date)'),
        ('idx_fact_transactions_time', '(transaction_time)')
    ) AS required(index_name, key_columns)
    LOOP
        SELECT lower(indexdef) INTO actual_definition
          FROM pg_catalog.pg_indexes
         WHERE schemaname = 'analytics' AND indexname = item.index_name;
        IF actual_definition IS NULL THEN
            RAISE EXCEPTION 'Required candidate index is missing: %', item.index_name;
        END IF;
        IF position('using btree ' || item.key_columns IN actual_definition) = 0 THEN
            RAISE EXCEPTION 'Index % has unexpected method or columns: %', item.index_name, actual_definition;
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'maven_ingestion' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) THEN
        RAISE EXCEPTION 'maven_ingestion role missing or has unsafe attributes';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'maven_dashboard_reader' AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) THEN
        RAISE EXCEPTION 'maven_dashboard_reader role missing or has unsafe attributes';
    END IF;
    IF pg_catalog.pg_has_role('maven_dashboard_reader', 'maven_ingestion', 'MEMBER') THEN
        RAISE EXCEPTION 'Dashboard reader inherits the ingestion role';
    END IF;
    IF NOT has_schema_privilege('maven_dashboard_reader', 'analytics', 'USAGE')
       OR has_schema_privilege('maven_dashboard_reader', 'analytics', 'CREATE') THEN
        RAISE EXCEPTION 'Dashboard schema privileges are incorrect';
    END IF;
    IF NOT has_table_privilege('maven_dashboard_reader', 'analytics.v_transactions_enriched', 'SELECT')
       OR NOT has_table_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'SELECT') THEN
        RAISE EXCEPTION 'Dashboard SELECT privilege is missing';
    END IF;
    IF has_table_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'INSERT')
       OR has_table_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'UPDATE')
       OR has_table_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'DELETE')
       OR has_table_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'TRUNCATE') THEN
        RAISE EXCEPTION 'Dashboard role has write privilege';
    END IF;
    IF NOT has_table_privilege('maven_ingestion', 'analytics.fact_transactions', 'SELECT')
       OR NOT has_column_privilege('maven_ingestion', 'analytics.fact_transactions', 'transaction_id', 'INSERT')
       OR has_column_privilege('maven_ingestion', 'analytics.fact_transactions', 'revenue', 'INSERT')
       OR has_table_privilege('maven_ingestion', 'analytics.fact_transactions', 'UPDATE')
       OR has_table_privilege('maven_ingestion', 'analytics.fact_transactions', 'DELETE')
       OR has_table_privilege('maven_ingestion', 'analytics.fact_transactions', 'TRUNCATE') THEN
        RAISE EXCEPTION 'Ingestion privileges are incorrect';
    END IF;
    IF has_any_column_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'INSERT')
       OR has_any_column_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'UPDATE')
       OR has_any_column_privilege('maven_dashboard_reader', 'analytics.fact_transactions', 'REFERENCES') THEN
        RAISE EXCEPTION 'Dashboard has a column-level write/reference privilege';
    END IF;
    IF EXISTS (
        SELECT 1
          FROM pg_catalog.pg_namespace n,
               LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) acl
         WHERE n.nspname = 'analytics' AND acl.grantee = 0
           AND acl.privilege_type IN ('USAGE','CREATE')
    ) OR EXISTS (
        SELECT 1
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace,
               LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
         WHERE n.nspname = 'analytics' AND c.relkind IN ('r','p','v','m','f')
           AND acl.grantee = 0
    ) THEN
        RAISE EXCEPTION 'PUBLIC has a privilege on analytics schema objects';
    END IF;
    IF EXISTS (
        SELECT 1
          FROM pg_catalog.pg_default_acl d,
               LATERAL aclexplode(d.defaclacl) acl
         WHERE d.defaclrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
           AND d.defaclobjtype = 'r'
           AND d.defaclnamespace IN (0, 'analytics'::regnamespace)
           AND acl.grantee = 0
    ) THEN
        RAISE EXCEPTION 'Object creator default privileges grant PUBLIC access on tables/views';
    END IF;
END
$indexes_and_roles$;

-- Check object-level PUBLIC grants. Do not alter privileges outside analytics.
WITH schema_acl AS (
    SELECT n.nspname, acl.grantee, acl.privilege_type
      FROM pg_catalog.pg_namespace n,
           LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) acl
     WHERE n.nspname = 'analytics'
), relation_acl AS (
    SELECT n.nspname, c.relname, acl.grantee, acl.privilege_type
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace,
           LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) acl
     WHERE n.nspname = 'analytics' AND c.relkind IN ('r','p','v','m','f')
)
SELECT 'PUBLIC_SCHEMA_PRIVILEGE' AS check_name, nspname AS object_name, privilege_type
  FROM schema_acl WHERE grantee = 0
UNION ALL
SELECT 'PUBLIC_OBJECT_PRIVILEGE', nspname || '.' || relname, privilege_type
  FROM relation_acl WHERE grantee = 0;

SELECT owner_role.rolname AS object_creator,
       COALESCE(namespace.nspname, '<global>') AS default_privilege_scope,
       d.defaclobjtype AS object_type,
       acl.grantee,
       acl.privilege_type,
       acl.is_grantable
  FROM pg_catalog.pg_default_acl d
  JOIN pg_catalog.pg_roles owner_role ON owner_role.oid = d.defaclrole
  LEFT JOIN pg_catalog.pg_namespace namespace ON namespace.oid = d.defaclnamespace,
       LATERAL aclexplode(d.defaclacl) acl
 WHERE owner_role.rolname = current_user
   AND (d.defaclnamespace = 0 OR namespace.nspname = 'analytics')
 ORDER BY default_privilege_scope, object_type, acl.grantee, acl.privilege_type;

-- Post-ingestion validation: zero rows are acceptable in a freshly-created DB.
SELECT
    (SELECT count(*) FROM analytics.fact_transactions) AS fact_record_count,
    (SELECT count(*) FROM analytics.dim_products) AS product_dimension_count,
    (SELECT count(*) FROM analytics.dim_stores) AS store_dimension_count,
    (SELECT count(*) FROM analytics.dim_date) AS date_dimension_count,
    (SELECT count(*) FROM analytics.dim_time) AS time_dimension_count,
    (SELECT count(*) - count(DISTINCT transaction_id) FROM analytics.fact_transactions) AS duplicate_transaction_ids,
    (SELECT COALESCE(sum(transaction_qty), 0) FROM analytics.fact_transactions) AS total_quantity,
    (SELECT COALESCE(sum(revenue), 0::numeric) FROM analytics.fact_transactions) AS total_revenue;

DO $post_ingestion_integrity$
DECLARE
    orphan_count BIGINT;
    view_count BIGINT;
    fact_count BIGINT;
    revenue_mismatch_count BIGINT;
BEGIN
    SELECT count(*) INTO orphan_count
      FROM analytics.fact_transactions f
      LEFT JOIN analytics.dim_products p ON p.product_id = f.product_id
      LEFT JOIN analytics.dim_stores s ON s.store_id = f.store_id
      LEFT JOIN analytics.dim_date d ON d.calendar_date = f.transaction_date
      LEFT JOIN analytics.dim_time tm ON tm.transaction_time = f.transaction_time
     WHERE p.product_id IS NULL OR s.store_id IS NULL OR d.calendar_date IS NULL OR tm.transaction_time IS NULL;
    IF orphan_count <> 0 THEN RAISE EXCEPTION 'Found % orphan fact rows', orphan_count; END IF;

    SELECT count(*) INTO revenue_mismatch_count
      FROM analytics.fact_transactions
     WHERE revenue IS DISTINCT FROM (transaction_qty * unit_price)::numeric(12,2);
    IF revenue_mismatch_count <> 0 THEN RAISE EXCEPTION 'Found % generated revenue mismatches', revenue_mismatch_count; END IF;

    SELECT count(*) INTO fact_count FROM analytics.fact_transactions;
    SELECT count(*) INTO view_count FROM analytics.v_transactions_enriched;
    IF fact_count <> view_count THEN
        RAISE EXCEPTION 'Fact/view row count mismatch: fact %, view %', fact_count, view_count;
    END IF;
END
$post_ingestion_integrity$;

SELECT
    (SELECT count(*) FROM analytics.fact_transactions) AS fact_rows,
    (SELECT count(*) FROM analytics.v_transactions_enriched) AS enriched_view_rows,
    (SELECT COALESCE(sum(transaction_qty), 0) FROM analytics.fact_transactions) AS total_units,
    (SELECT COALESCE(sum(revenue), 0::numeric) FROM analytics.fact_transactions) AS total_revenue,
    (SELECT count(*) FROM analytics.fact_transactions f LEFT JOIN analytics.v_transactions_enriched v USING (transaction_id) WHERE v.transaction_id IS NULL) AS fact_missing_from_view;
