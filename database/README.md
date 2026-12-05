# Database Layer — Maven Roasters Analytics

## Purpose and relationship to DB-01

This directory contains the executable PostgreSQL implementation of the DB-01 Star Schema and the ETL-01 initial loader. It defines the `analytics` namespace, one fact table, four dimensions, an enriched read view, candidate indexes, least-privilege group roles, and the atomic initial load for the validated historical CSV. It does not create a database or provision Supabase resources.

The model preserves the DB-01 grain: one fact row per source `transaction_id`. IDs are source values, gaps are valid, and repeated non-ID attributes do not cause deduplication. Unit price is stored per fact. The view rebuilds the 22 DATA-03 attributes. `revenue` is a stored generated value, not a column accepted from an import.

## Compatibility and design references

- Compatibility target: PostgreSQL **15 or newer**. The actual target service version must be recorded in DB-03.
- Dedicated schema: `analytics`. It is deliberately separate from Supabase `auth`, `storage`, and default `public` objects, and is not intended to be exposed as a Supabase Data API schema.
- Money: `NUMERIC(10,2)` unit price and `NUMERIC(12,2)` line revenue. These exact numeric types have finite maxima USD 99,999,999.99 and USD 9,999,999,999.99 respectively. PostgreSQL rounds values to a declared scale before constraints evaluate; input precision beyond two decimals must therefore be rejected by reusable preprocessing before binding/casting. `NaN` is explicitly rejected; constrained NUMERIC cannot hold positive or negative infinity.
- Calendar consistency uses numeric `EXTRACT` fields and an explicit English weekday `CASE`, not locale-formatted weekday names. ISO week-year is built from `ISOYEAR` and `WEEK`.
- `Other` means the PRD's “Outside initial time bands” fallback. It is retained for valid local transaction times outside the initial bands and does not indicate official opening hours.
- The enriched view is a regular `security_invoker` view. PostgreSQL checks the reader's access to the view's base tables; the reader role receives SELECT on both the view and required tables.

Official PostgreSQL 15 references checked for this implementation: [generated columns](https://www.postgresql.org/docs/15/ddl-generated-columns.html), [numeric types](https://www.postgresql.org/docs/15/datatype-numeric.html), [date/time functions](https://www.postgresql.org/docs/15/functions-datetime.html), [constraints](https://www.postgresql.org/docs/15/ddl-constraints.html), [CREATE VIEW](https://www.postgresql.org/docs/15/sql-createview.html), [ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/15/sql-alterdefaultprivileges.html), [CREATE ROLE](https://www.postgresql.org/docs/15/sql-createrole.html), and [privileges](https://www.postgresql.org/docs/15/ddl-priv.html).

## Files

| File | Purpose |
|---|---|
| `schema.sql` | Namespace, five tables, keys, generated revenue and named integrity constraints. |
| `indexes.sql` | Four B-tree index candidates. PK indexes are created by PK constraints and are not duplicated. |
| `views.sql` | `analytics.v_transactions_enriched`, explicit 22-column relational projection. |
| `roles.sql` | NOLOGIN `maven_ingestion` and `maven_dashboard_reader` groups, object grants and creator-scoped defaults. |
| `validation.sql` | Structural/schema-drift, catalog/privilege, and post-ingestion integrity checks. Empty tables are valid. |
| `tests/schema_tests.sql` | Disposable transactional positive, negative, generated-column, view and effective-role tests. All fixture writes roll back. |
| `tests/validate_static.py` | Repeatable static artifact checks and source hash report generator; it is not a PostgreSQL parser or runtime test. |
| `etl/` | Reusable source validation, transformation, atomic COPY load, and source-to-view reconciliation for ETL-01. |
| `tests/validate_initial_load.py` | Synthetic validation and rollback-only integration checks; never commits fixtures. |

## ETL-01 initial historical load

The approved final CSV is loaded only through `DATABASE_INGESTION_URL`; post-commit verification uses an independent `DATABASE_READONLY_URL` session. Run commands from the project root with the project `.venv`:

```powershell
# Non-mutating preflight (safe default)
.\.venv\Scripts\python.exe -m database.etl.initial_load

# Source-rule tests and rollback-only database fixture
.\.venv\Scripts\python.exe database\tests\validate_initial_load.py

# Explicit, atomic initial load; never use admin credentials for writes
.\.venv\Scripts\python.exe -m database.etl.initial_load --load

# Independent, read-only full reconciliation
.\.venv\Scripts\python.exe -m database.etl.initial_load --reconcile-only

# Re-run full reconciliation; identical loaded data is a no-op
.\.venv\Scripts\python.exe -m database.etl.initial_load --load
```

The loader checks DATA-05 lineage hashes, verifies the complete 22-column source, serializes money as Decimal, loads dimensions before facts using COPY, and excludes the generated revenue column. It rechecks the target under a transaction-scoped advisory lock, reconciles every view row before commit, and independently rechecks committed data with the dashboard login. It stops without repair on partial or conflicting target state. Incremental CSV ingestion is documented below and in `docs/database/etl_pipeline.md`.

## ETL-02 incremental ingestion

The incremental CLI accepts an explicit CSV path with either the approved 11 source fields (column order may vary) or the exact ordered 22-column enriched contract. It is dry-run by default. A dry-run validates, recomputes supplied features, calculates a canonical conflict plan with a read-only dashboard session, and writes no database rows. Permanent ingestion requires `--execute` and uses only `DATABASE_INGESTION_URL`.

```powershell
# Dry-run: safe default; fixture is synthetic and must not be executed permanently
.\.venv\Scripts\python.exe -m database.etl.incremental_load --input database/tests/fixtures/incremental_batch_example.csv

# Explicit permanent execution for a reviewed, authorized real batch
.\.venv\Scripts\python.exe -m database.etl.incremental_load --input path\to\approved_batch.csv --execute

# A repeated identical batch is a no-op; the CLI reports NO_NEW_RECORDS
.\.venv\Scripts\python.exe -m database.etl.incremental_load --input path\to\approved_batch.csv --execute

# Local, mock and rollback-only runtime validation; does not commit fixtures
.\.venv\Scripts\python.exe -m database.tests.validate_incremental_load
```

Batch validation rejects invalid records and conflicting canonical transaction IDs. Identical IDs repeated in a batch are represented by one candidate plus an explicit excess-duplicate count. Against PostgreSQL, all 22 canonical attributes including product/store metadata are compared: an exact existing transaction is skipped, while any content or dimension-metadata conflict rejects the whole batch. Distinct IDs with matching business attributes remain separate facts. Text is trimmed by the approved DATA-02 rules; prices are Decimal cents; date/time features are recomputed. A supplied enriched CSV is accepted only after all 11 supplied derived attributes are checked against independently recomputed values.

Dimensions are inserted before facts in one transaction, under the same transaction-scoped advisory lock used by ETL-01. New product/store members and observed times are added, and the date dimension is expanded continuously over the combined minimum and maximum dates, including backfills and future dates. `revenue` is never inserted; PostgreSQL generates it. The loader rechecks IDs and metadata while holding the lock, reconciles count/quantity/revenue deltas, FKs, calendar continuity and every accepted source row, then commits once. Any failure rolls back the complete batch. Advisory locking coordinates these project loaders; database constraints remain necessary for other writers.

If the connection outcome around COMMIT is uncertain, the loader reconnects using the verified read-only dashboard role and compares the complete canonical batch state. It classifies the result without automatically retrying. A partial or conflicting observation remains unresolved for investigation. Timing and database/relation size snapshots are recorded when available; simulated commit classifications are explicitly mock evidence, not a live network-fault test. The provided fixture is synthetic and is for dry-run or rollback-only validation only. No owner-provided business batch was available during ETL-02, so no incremental transaction was committed to the historical database.

## Script execution order

Run only in a dedicated disposable PostgreSQL database during DB-02 testing, or in the explicitly authorized project database during a later setup task. Never point the test script at production or a database containing useful data.

1. `database/schema.sql`
2. `database/indexes.sql`
3. `database/views.sql`
4. `database/roles.sql`
5. `database/validation.sql`
6. `database/tests/schema_tests.sql` in a disposable database/session with authority to `SET ROLE` to both groups

Example after a test database has been provisioned separately:

```powershell
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/schema.sql
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/indexes.sql
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/views.sql
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/roles.sql
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/validation.sql
psql -X -v ON_ERROR_STOP=1 "$env:DB02_TEST_URL" -f database/tests/schema_tests.sql
```

`DB02_TEST_URL` is a placeholder variable and must be set only in a local secure shell; no actual connection string belongs in this repository. Do not commit `.env` credentials.

## Required privileges

- `schema.sql`, `indexes.sql`, and `views.sql`: run as the designated schema owner/migration administrator, with namespace/table/index/view privileges. The schema is created with the executing role as owner if it does not exist.
- `roles.sql`: run as the designated administrator with `CREATEROLE` or superuser capability and grant authority on analytics objects. It creates only NOLOGIN group roles; DB-03 provisions login roles/credentials separately.
- `validation.sql`: read access to the relevant system catalogs and analytics objects; least-privilege inspection may require a database administrator.
- `schema_tests.sql`: run as a superuser or as an isolated test principal allowed to `SET ROLE` to both project groups. Role changes execute real SELECT/INSERT/UPDATE/DELETE/TRUNCATE/DDL statements and assert expected SQLSTATEs.

The schema owner is the administrator/schema owner. Do not use it as the dashboard connection. The importer receives SELECT and INSERT only; fact INSERT is column-scoped and excludes generated `revenue`. The dashboard reader gets SELECT and no write, ownership, schema CREATE, CREATEROLE, CREATEDB, BYPASSRLS or replication attributes. Never grant the dashboard role membership in the ingestion or administrator role. Login principals and passwords are outside this SQL package.

`ALTER DEFAULT PRIVILEGES` is scoped to the current object-creator role and `analytics` schema. PostgreSQL adds schema-specific defaults to global defaults; a schema-scoped REVOKE cannot cancel a PUBLIC privilege that was granted globally. Inspect deployment-owner defaults and use a controlled owner; do not apply broad global privilege changes here.

## Integrity and schema drift behavior

`CREATE SCHEMA/TABLE/INDEX IF NOT EXISTS` makes a fresh deployment script rerunnable when existing names are compatible; it does **not** prove existing definitions match. The SQL does not claim idempotence until repeat execution is tested. `validation.sql` checks column types/order, PK/FK/check definitions, generated-column metadata, view shape, indexes, roles and effective grants to expose drift. It does not repair or drop drifted objects. There are no DROP, TRUNCATE, or cascade-reset statements in the setup scripts.

Text constraints reject empty/whitespace-only values and ASCII leading/trailing whitespace after preprocessing. The reusable Python preprocessor remains responsible for canonical trimming (including Python-recognized Unicode whitespace) before values reach PostgreSQL. Similarly, `TIME(0)` may coerce fractional seconds and `NUMERIC(p,2)` may coerce excess scale before constraints; preprocessing must validate raw input before casts.

## Indexing decisions

The implementation creates:

- `idx_fact_transactions_date_time_id` for date-range prefix filtering and deterministic transaction ordering/pagination; it replaces a redundant standalone date candidate because `transaction_date` is its leading key.
- `idx_fact_transactions_store_date` and `idx_fact_transactions_product_date` for combined store/product and date filters.
- `idx_fact_transactions_time` for time filtering/joins; its benefit is uncertain until real plans are measured.

No category/type index is created: those labels live on only 80 product dimension rows in the current baseline, and category/type queries join by product key. Reconsider from real `EXPLAIN (ANALYZE, BUFFERS)` and filter patterns after data load. Every extra index consumes storage and adds ingestion write work; no performance measurements exist yet.

## Analytical view

`analytics.v_transactions_enriched` uses explicit inner joins to each dimension and exposes the DATA-03 column order. Natural-key constraints ensure each fact joins to at most one dimension member. Revenue is selected from the generated fact column. Date coverage, product/store lists, ranks, growth, contribution and ABC classes are not hardcoded or persisted in the view.

## Validation procedure

- Static artifact review/check: `.venv\Scripts\python.exe database/tests/validate_static.py`. It checks file presence, expected SQL object declarations, all 22 view outputs, constraint/index/role markers, no obvious destructive statements or credential literals, expected input hashes, and JSON/manifest consistency. It does not parse or execute SQL.
- Runtime structural check: execute `database/validation.sql` after the four setup scripts. Its empty-schema mode accepts zero data. Its post-ingestion assertions check dynamic counts, orphans, generated revenue and fact/view reconciliation without hardcoded historical counts.
- Isolated runtime cases: execute `database/tests/schema_tests.sql`; expected constraint and permission rejections require their specific SQLSTATE. The outer transaction is rolled back, including all synthetic rows.
- Before/after data hash check: compare the hashes listed in `outputs/statistics/database_schema_validation.json`; schema implementation must not change raw, intermediate or final CSV data.

## Runtime status and limitations

The initial DB-02 environment check found no local `psql` executable or PostgreSQL Windows service. No engine was installed, no Docker was added, and no external/Supabase connection was attempted. Consequently SQL parsing, DDL execution, actual system-catalog inspection, runtime schema tests, effective role switching, and repeat-execution behavior are **NOT RUN**. Static validation does not imply PostgreSQL runtime success.

DB-02 is therefore **IMPLEMENTATION READY — RUNTIME VALIDATION PENDING**. Complete runtime checks against an authorized isolated PostgreSQL 15+ database in DB-03 before any initial data loading. The database's actual version, generated-column expression, grants/effective memberships, `EXPLAIN` plans, storage, and quota remain to be verified there.

## DB-03A connection preparation and validation

Install the connection client dependencies into the project environment only:

```powershell
.\.venv\Scripts\python.exe -m pip install -r database/requirements.txt
.\.venv\Scripts\python.exe -m pip check
.\.venv\Scripts\python.exe database/tests/validate_connection.py
```

Copy `database/.env.example` to `database/.env.local` and set the owner-managed connection URL locally. Never print or commit that file. At DB-03A the application URLs were blank; DB-03C later provisioned the dedicated application login roles and stored their independent connection URLs only in the ignored local environment file.

The validator makes only metadata `SELECT` queries in a read-only transaction, applies a connection timeout, and explicitly forces `sslmode=verify-full`. It requires the Supabase database CA certificate downloaded from Database Settings. Configure its path through `DATABASE_SSLROOTCERT` or `PGSSLROOTCERT`, or the libpq default `~/.postgresql/root.crt`. If the CA is unavailable, the validator stops without attempting a weaker TLS mode and records connection-dependent checks as NOT_RUN. Client-to-pooler TLS verification and the PostgreSQL backend connection's `pg_stat_ssl` state are reported separately; a TLS session alone is not proof of certificate identity verification.

`current_database()` and the pooler endpoint can be verified over PostgreSQL, but the Supabase dashboard display name is not exposed by the PostgreSQL protocol. Confirm the project reference in the owner-managed dashboard connection settings; the script never logs the host, username, password, or connection URL.

The DB-03A connection was validated with `database/certs/prod-ca-2021.crt` using `sslmode=verify-full`. The certificate parsed and loaded as a CA trust store and is valid through 2031-04-26. All 12 recorded connection checks passed. The actual server reported PostgreSQL 17.12, database `postgres`, and active client TLS; `pg_stat_ssl` reported backend TLSv1.3. The `analytics` schema, its relations, and Maven application roles were absent at validation time; DB-03A did not deploy them. The database size at that time was 11,146,931 bytes. See `outputs/statistics/supabase_connection_validation.json` for the sanitized runtime report. The connection used the owner-provided project endpoint, but PostgreSQL does not expose the Supabase dashboard display name for independent verification.

## DB-03B schema deployment and runtime validation

Pre-deployment checks:

```powershell
.\.venv\Scripts\python.exe database/tests/validate_connection.py
.\.venv\Scripts\python.exe database/tests/validate_static.py
```

An explicit one-time deployment plus runtime validation uses:

```powershell
.\.venv\Scripts\python.exe database/tests/validate_runtime.py --deploy
```

`--deploy` is required to run DDL. It refuses to proceed unless the owner-configured Singapore Session Pooler and DB-03A identity match, `verify-full` and the configured CA succeed, dataset hashes match DATA-05, the `.env.local` remains ignored/untracked, and the `analytics` schema and Maven application roles are absent. It applies only `schema.sql`, `indexes.sql`, and `views.sql` after removing their individual transaction delimiters and executes them inside one transaction. On failure PostgreSQL rolls back the uncommitted deployment; the script inspects and records the resulting state without dropping objects. Ordinary invocation of `validate_runtime.py` never deploys or recreates objects.

At DB-03B close, the runtime validator executed the role-independent portion of `schema_tests.sql` in a rollback-only transaction, checked applicable `validation.sql` assertions, inspected system catalogs and empty table/view counts, and ran representative `EXPLAIN (FORMAT JSON)` queries without `ANALYZE`. Effective dashboard/ingestion privileges were then NOT_RUN and deferred to DB-03C. DB-03C has since completed those checks; see the role-security section below. Empty database plans are structural evidence only, not historical-data performance validation.

DB-03B completed against PostgreSQL 17.12: the `analytics` schema is owned by `postgres`, contains the five approved tables and `v_transactions_enriched`, five primary keys, four restricted foreign keys, 18 validated checks, four additional valid B-tree indexes, and the 22-column enriched view. The applicable SQL checks and 30 role-independent negative test cases passed; all test fixtures rolled back. Fourteen representative `EXPLAIN (FORMAT JSON)` plans passed. At DB-03B close, all relations were empty and application roles had not yet been created; the report recorded 31 PASS, 0 FAIL, and 1 NOT_RUN deferred to DB-03C. DB-03C later provisioned and tested the roles and safely replayed the four setup scripts in a rolled-back transaction. DATA-05 source hashes remain unchanged. See the runtime and security reports for the final state. Empty-schema physical size does not estimate production capacity.

## DB-03C application roles and security validation

Provision application credentials only with the project environment and the designated administrator URL. Provisioning is separate from ordinary validation:

```powershell
.\.venv\Scripts\python.exe database/scripts/provision_roles.py
.\.venv\Scripts\python.exe database/tests/validate_security.py --data-api-owner-confirmed-disabled
```

The provisioning utility uses cryptographically independent passwords and the verified Session Pooler target, preserves `DATABASE_ADMIN_URL` and the CA setting, and updates only the two application URL variables. It refuses partial role state, unexpected objects/data, endpoint or hash drift, and arbitrary credential replacement. It never prints connection URLs, passwords, or verifiers. Re-running it after successful provisioning validates the existing contract and does not rotate or rewrite credentials. The security validator is non-provisioning; it uses separate admin, ingestion, and dashboard sessions, enforces `sslmode=verify-full`, and only performs read operations or rollback-only security fixtures.

Role contract: `maven_ingestion` and `maven_dashboard_reader` are NOLOGIN groups. `maven_ingestion_login` inherits only the ingestion group; it can SELECT approved analytics relations and INSERT dimension rows plus the source columns of facts (not generated `revenue`). It cannot UPDATE, DELETE, TRUNCATE, create/alter/drop persistent objects, grant memberships, or assume another application/admin role. `maven_dashboard_login` inherits only the read group and has SELECT on the five base tables and enriched view. Both login roles have no elevated PostgreSQL attributes and own no application objects. Group defaults remain scoped to objects created by `postgres` in `analytics`; newly introduced object creators must review and explicitly set their own default grants.

DB-03C passed 60 runtime checks with no failures or unrun checks. Ingestion and dashboard connections authenticated directly as their respective login roles over verified TLS. Positive ingestion tests inserted a temporary product, store, date, time, and fact, read generated revenue and the enriched view, then rolled back. Twenty-two unauthorized operation checks received the expected authorization SQLSTATE; no fixture remained. The four approved setup scripts also replayed inside a transaction and were rolled back, with relation count and login memberships unchanged. All five tables and the view remain empty; DATA-05 hashes are unchanged. The accessible Supabase `public.rls_auto_enable` SECURITY DEFINER event-trigger function rejects ordinary direct invocation (SQLSTATE `0A000`); no analytics/public application function path was found. No global/platform roles or privileges were changed.

The project owner confirmed manually that Supabase Data API remains disabled. PostgreSQL cannot independently inspect that Dashboard setting; the validation report labels this as owner confirmation, not database-side proof. No historical data was loaded and ETL-01 has not started. See `docs/database/supabase_setup.md` and `outputs/statistics/database_security_validation.json`.
