"""Run DB-02 static artifact checks and write its evidence JSON.

This deliberately does not parse or execute PostgreSQL SQL. Runtime validation
must be performed against an authorized PostgreSQL 15+ instance.
"""
from __future__ import annotations

import csv
import hashlib
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPORT_PATH = ROOT / "outputs/statistics/database_schema_validation.json"
SOURCE_PATHS = {
    "raw_workbook": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "cleaned_intermediate": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "enriched_intermediate": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
    "final_dataset": ROOT / "data/processed/coffee_shop_sales_cleaned.csv",
}
EXPECTED_HASHES = {
    "raw_workbook": "287d06d19f7a832d48f1deea7b149836fb32d591010f060bdcf8d1959653bfe1",
    "cleaned_intermediate": "152a27a32035680a26a5327f5d1d3fad9552fd32b98a89a816bec08b8c093eb4",
    "enriched_intermediate": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
    "final_dataset": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
}
SQL_FILES = [
    "database/schema.sql", "database/indexes.sql", "database/views.sql",
    "database/roles.sql", "database/validation.sql", "database/tests/schema_tests.sql",
]
DELIVERABLES = SQL_FILES + ["database/README.md"]
EXPECTED_COLUMNS = [
    "transaction_id", "transaction_date", "transaction_time", "transaction_qty", "store_id",
    "store_location", "product_id", "unit_price", "product_category", "product_type",
    "product_detail", "revenue", "year", "month", "year_month", "quarter", "week",
    "day_name", "day_of_week", "is_weekend", "hour", "time_period",
]
TABLE_COLUMNS = {
    "dim_products": ["product_id", "product_category", "product_type", "product_detail"],
    "dim_stores": ["store_id", "store_location"],
    "dim_date": ["calendar_date", "year", "month", "year_month", "quarter", "week", "day_name", "day_of_week", "is_weekend"],
    "dim_time": ["transaction_time", "hour", "time_period"],
    "fact_transactions": ["transaction_id", "product_id", "store_id", "transaction_date", "transaction_time", "transaction_qty", "unit_price", "revenue"],
}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def main() -> int:
    checks: list[dict] = []

    def add(check_id: str, name: str, passed: bool, evidence: str) -> None:
        checks.append({"check_id": check_id, "name": name, "status": "PASS" if passed else "FAIL", "evidence": evidence})

    hashes_before = {key: sha256(path) for key, path in SOURCE_PATHS.items() if path.is_file()}
    db01_report_path = ROOT / "outputs/statistics/database_model_validation.json"
    baseline_path = ROOT / "outputs/statistics/kpi_baseline.json"
    db01_report = json.loads(db01_report_path.read_text(encoding="utf-8")) if db01_report_path.is_file() else {}
    baseline = json.loads(baseline_path.read_text(encoding="utf-8")) if baseline_path.is_file() else {}

    missing = [p for p in DELIVERABLES if not (ROOT / p).is_file()]
    add("ST-001", "DB-02 artifacts present", not missing, f"missing={missing}")
    add("ST-002", "DB-01 gate and baseline available", db01_report.get("passed_checks") == 37 and db01_report.get("failed_checks") == 0 and baseline.get("prd_version") == "0.3", f"DB01={db01_report.get('passed_checks')} PASS/{db01_report.get('failed_checks')} FAIL; PRD={baseline.get('prd_version')}")

    schema = (ROOT / "database/schema.sql").read_text(encoding="utf-8")
    indexes = (ROOT / "database/indexes.sql").read_text(encoding="utf-8")
    view_sql = (ROOT / "database/views.sql").read_text(encoding="utf-8")
    roles = (ROOT / "database/roles.sql").read_text(encoding="utf-8")
    validation = (ROOT / "database/validation.sql").read_text(encoding="utf-8")
    tests = (ROOT / "database/tests/schema_tests.sql").read_text(encoding="utf-8")
    all_setup = "\n".join([schema, indexes, view_sql, roles])

    table_declarations = re.findall(r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+analytics\.([a-z_]+)", schema, flags=re.I)
    add("ST-003", "Five schema-qualified base tables", set(table_declarations) == set(TABLE_COLUMNS) and len(table_declarations) == 5, f"declared={table_declarations}")
    dictionary_path = ROOT / "docs/database/data_dictionary.csv"
    source_mapping_path = ROOT / "docs/database/source_to_target_mapping.csv"
    analytical_mapping_path = ROOT / "docs/database/analytical_query_mapping.csv"
    dictionary = read_csv(dictionary_path) if dictionary_path.is_file() else []
    source_mapping = read_csv(source_mapping_path) if source_mapping_path.is_file() else []
    analytical_mapping = read_csv(analytical_mapping_path) if analytical_mapping_path.is_file() else []
    dictionary_keys = {(row["table_name"], row["column_name"]) for row in dictionary}
    target_keys = {(table, col) for table, columns in TABLE_COLUMNS.items() for col in columns}
    add("ST-004", "DB-01 dictionary covers 26 target columns", len(dictionary) == 26 and dictionary_keys == target_keys, f"dictionary rows={len(dictionary)}; model columns={len(target_keys)}")
    final_header = next(csv.reader((ROOT / "data/processed/coffee_shop_sales_cleaned.csv").open("r", encoding="utf-8-sig", newline="")), [])
    mapped_sources = [row["source_column"] for row in source_mapping]
    add("ST-005", "All 22 source fields mapped exactly once", len(mapped_sources) == 22 and set(mapped_sources) == set(final_header) and len(set(mapped_sources)) == 22, f"mapping={len(mapped_sources)}; final CSV header={len(final_header)}")
    add("ST-006", "Setup scripts have transaction boundaries", all(re.search(r"\bBEGIN\s*;", content, re.I) and re.search(r"\bCOMMIT\s*;", content, re.I) for content in [schema, indexes, view_sql, roles]), "schema/index/view/roles scripts begin and commit a transaction")
    setup_without_comments = re.sub(r"--[^\n]*", "", all_setup)
    destructive_statement = re.search(r"^\s*(DROP\s+(DATABASE|SCHEMA|TABLE)|TRUNCATE)\b", setup_without_comments, re.I | re.M)
    add("ST-007", "Setup SQL has no destructive reset command", destructive_statement is None, "setup scripts checked for executable DROP/TRUNCATE statements; test script separately asserts denied TRUNCATE")
    add("ST-008", "Schema drift warning mechanism present", "IF NOT EXISTS" in schema and "schema drift" in (ROOT / "database/README.md").read_text(encoding="utf-8").lower() and "possible schema drift" in validation.lower(), "CREATE IF NOT EXISTS caveat documented; validation has structural assertions")

    required_constraints = [
        "pk_dim_products", "pk_dim_stores", "pk_dim_date", "pk_dim_time", "pk_fact_transactions",
        "fk_fact_transactions_product", "fk_fact_transactions_store", "fk_fact_transactions_date", "fk_fact_transactions_time",
        "ck_dim_date_calendar_consistency", "ck_dim_time_period_consistency",
        "ck_fact_transactions_positive_quantity", "ck_fact_transactions_valid_price",
    ]
    fk_lines = [line.strip() for line in schema.splitlines() if "REFERENCES analytics." in line]
    action_order_ok = len(fk_lines) == 4 and all(
        line.index("ON DELETE RESTRICT") < line.index("ON UPDATE RESTRICT")
        for line in fk_lines if "ON DELETE RESTRICT" in line and "ON UPDATE RESTRICT" in line
    )
    add("ST-009", "Named PK/FK/check constraints and safe actions", all(name in schema for name in required_constraints) and action_order_ok and "ON UPDATE CASCADE" not in schema.upper() and "ON DELETE CASCADE" not in schema.upper(), f"required names={len(required_constraints)}; FK action order compliant={action_order_ok}; cascade absent")
    add("ST-010", "Generated stored NOT NULL revenue expression", bool(re.search(r"revenue\s+NUMERIC\s*\(12,\s*2\)\s+GENERATED\s+ALWAYS\s+AS\s*\(transaction_qty\s*\*\s*unit_price\)\s+STORED\s+NOT\s+NULL", schema, re.I)), "revenue is a required stored generated value from quantity × unit_price")
    calendar_ok = all(x in schema for x in ["isfinite(calendar_date)", "EXTRACT(ISOYEAR", "EXTRACT(WEEK", "EXTRACT(ISODOW", "WHEN 1 THEN 'Monday'", "WHEN 7 THEN 'Sunday'"])
    time_ok = all(x in schema for x in ["TIME '06:00:00'", "TIME '11:59:59'", "TIME '12:00:00'", "TIME '16:59:59'", "TIME '17:00:00'", "TIME '20:59:59'", "TIME '24:00:00'", "ELSE 'Other'"])
    add("ST-011", "Locale-independent calendar and time constraints", calendar_ok and time_ok and not re.search(r"to_char\s*\([^)]*day", schema, re.I), "finite date, ISO fields, explicit English weekday CASE, time bands and 24:00 exclusion found")
    index_columns = {
        "idx_fact_transactions_date_time_id": "(transaction_date, transaction_time, transaction_id)",
        "idx_fact_transactions_store_date": "(store_id, transaction_date)",
        "idx_fact_transactions_product_date": "(product_id, transaction_date)",
        "idx_fact_transactions_time": "(transaction_time)",
    }
    index_ok = all(re.search(rf"CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+{name}\s+ON\s+analytics\.fact_transactions\s+USING\s+btree\s*{re.escape(columns)}", indexes, re.I) for name, columns in index_columns.items())
    add("ST-012", "Candidate B-tree indexes match DB-01", index_ok and len(re.findall(r"CREATE\s+INDEX", indexes, re.I)) == 4, f"candidate indexes={list(index_columns)}; PK duplicate index declarations absent")

    match = re.search(r"AS\s+SELECT\s+(.*?)\s+FROM\s+analytics\.fact_transactions\s+AS\s+f", view_sql, re.I | re.S)
    view_cols = []
    if match:
        for raw in match.group(1).split(","):
            expression = raw.strip()
            view_cols.append(expression.rsplit(".", 1)[-1])
    view_ok = view_cols == EXPECTED_COLUMNS
    add("ST-013", "Enriched view explicit 22-column contract/order", view_ok and "security_invoker = true" in view_sql and "SELECT *" not in view_sql.upper(), f"view columns={len(view_cols)}; order_match={view_ok}")
    safe_role_attrs = all(x in roles for x in ["NOLOGIN", "NOSUPERUSER", "NOCREATEDB", "NOCREATEROLE", "NOREPLICATION", "NOBYPASSRLS"])
    add("ST-014", "Role design uses NOLOGIN groups and minimum grants", all(x in roles for x in ["maven_ingestion", "maven_dashboard_reader", "GRANT SELECT", "GRANT INSERT (", "REVOKE ALL ON SCHEMA analytics FROM PUBLIC"]) and safe_role_attrs and "PASSWORD '" not in roles.upper(), "group roles, column-level fact INSERT, no elevated attributes or credentials")
    add("ST-015", "Default privilege scope documented and explicit", "ALTER DEFAULT PRIVILEGES IN SCHEMA analytics" in roles and "global" in roles.lower() and "REVOKE ALL ON TABLES FROM PUBLIC" in roles, "defaults scoped to current creator and analytics schema")
    catalog_terms = ["information_schema.columns", "pg_catalog.pg_constraint", "pg_catalog.pg_attribute", "pg_catalog.pg_attrdef", "pg_catalog.pg_indexes", "pg_catalog.pg_roles", "has_table_privilege", "has_any_column_privilege", "aclexplode"]
    add("ST-016", "Validation SQL inspects structural and access catalogs", all(term in validation for term in catalog_terms), f"catalog/privilege checks={sum(term in validation for term in catalog_terms)}/{len(catalog_terms)}")
    test_terms = [
        "duplicate transaction ID", "unknown product FK", "unknown store FK", "unknown date FK", "unknown time FK",
        "zero quantity", "negative quantity", "zero unit price", "negative unit price", "NaN unit price",
        "generated revenue overflow", "manual generated revenue insertion", "24:00:00 rejected", "invalid ISO week-year feature",
        "dashboard INSERT denied", "dashboard UPDATE denied", "dashboard DELETE denied", "dashboard TRUNCATE denied",
        "ingestion UPDATE denied", "ingestion DELETE denied", "ingestion TRUNCATE denied", "ROLLBACK;",
    ]
    add("ST-017", "Isolated test coverage markers", all(term in tests for term in test_terms) and "expected_sqlstate" in tests and "actual_sqlstate" in tests, f"asserted cases={len(test_terms)}; exact SQLSTATE helper present")
    add("ST-018", "No credentials embedded in SQL/docs", not re.search(r"postgres(?:ql)?://[^\s'\"]+|PASSWORD\s+'[^']+'|SERVICE_ROLE_KEY\s*=\s*[^\s]+", all_setup + tests, re.I), "credential literal patterns not found in SQL artifacts")
    readme_lower = (ROOT / "database/README.md").read_text(encoding="utf-8").lower()
    add("ST-019", "README records order, safety, compatibility and pending runtime", all(x in readme_lower for x in ["postgresql **15 or newer**", "execution order", "not run", "numeric(p,2)", "schema drift", "db-03"]), "operational guidance is present")

    hash_match = hashes_before == EXPECTED_HASHES
    add("ST-020", "Source hashes match DATA-05 references", hash_match, json.dumps(hashes_before, sort_keys=True))
    hashes_after = {key: sha256(path) for key, path in SOURCE_PATHS.items() if path.is_file()}
    add("ST-021", "Source hashes unchanged during DB-02", hashes_before == hashes_after, json.dumps(hashes_after, sort_keys=True))

    psql = shutil.which("psql")
    pg_ctl = shutil.which("pg_ctl")
    postgres = shutil.which("postgres")
    runtime_checks = [
        {"check": "PostgreSQL server version", "status": "NOT_RUN", "reason": "No local PostgreSQL client/service found; external connection not authorized."},
        {"check": "SQL parse and schema/index/view/role execution", "status": "NOT_RUN", "reason": "No PostgreSQL runtime; static checks do not parse SQL."},
        {"check": "System catalog structural and drift validation", "status": "NOT_RUN", "reason": "Requires executing validation.sql on PostgreSQL."},
        {"check": "Constraint/generated revenue/view fixtures", "status": "NOT_RUN", "reason": "schema_tests.sql not executed."},
        {"check": "Effective dashboard and ingestion privileges", "status": "NOT_RUN", "reason": "Requires actual SET ROLE execution against disposable PostgreSQL."},
        {"check": "Fixture rollback / no synthetic residue", "status": "NOT_RUN", "reason": "Runtime tests not executed."},
        {"check": "Repeat execution/idempotence behavior", "status": "NOT_RUN", "reason": "No runtime; CREATE IF NOT EXISTS is not treated as schema validation."},
        {"check": "EXPLAIN, database and index storage", "status": "NOT_RUN", "reason": "No PostgreSQL dataset has been loaded; performance/storage not measured."},
    ]
    passed = sum(x["status"] == "PASS" for x in checks)
    failed = sum(x["status"] == "FAIL" for x in checks)
    not_run = sum(x["status"] == "NOT_RUN" for x in runtime_checks)
    report = {
        "task": "DB-02",
        "prd_version": "0.3",
        "database_model_reference": "docs/database/database_model.md; Star Schema DB-01",
        "postgresql_compatibility_target": ">= 15",
        "postgresql_actual_version": None,
        "sql_files": SQL_FILES,
        "documentation_files": ["database/README.md"],
        "static_validator": "database/tests/validate_static.py",
        "table_definitions": TABLE_COLUMNS,
        "view_definitions": {"analytics.v_transactions_enriched": EXPECTED_COLUMNS},
        "constraint_summary": {"primary_keys": 5, "foreign_keys": 4, "check_constraints": 18, "referential_actions": "ON DELETE RESTRICT; ON UPDATE RESTRICT"},
        "index_summary": [{"name": name, "table": "analytics.fact_transactions", "method": "btree", "columns": columns.strip("()"), "runtime_measurement": "NOT_RUN"} for name, columns in index_columns.items()],
        "role_privilege_summary": {
            "maven_ingestion": "NOLOGIN group; USAGE/SELECT; INSERT dimensions and fact source columns only; no update/delete/truncate/DDL grants",
            "maven_dashboard_reader": "NOLOGIN group; USAGE/SELECT only; no schema CREATE or ownership",
            "public": "REVOKE on analytics schema and its tables/views; runtime effective ACL audit NOT_RUN",
            "runtime_role_tests": "NOT_RUN",
        },
        "static_validation": {"passed_checks": passed, "failed_checks": failed, "checks": checks},
        "runtime_validation": {"passed_checks": 0, "failed_checks": 0, "not_run_checks": not_run, "checks": runtime_checks},
        "test_environment": {"psql_available": bool(psql), "pg_ctl_available": bool(pg_ctl), "postgres_server_binary_available": bool(postgres), "database_created": False, "external_connection_attempted": False},
        "source_hashes_before": hashes_before,
        "source_hashes_after": hashes_after,
        "open_issues": [
            "No PostgreSQL runtime checks have executed; complete them against an authorized isolated PostgreSQL 15+ database.",
            "Confirm PostgreSQL/Supabase actual version and default privilege behavior in DB-03.",
            "Measure EXPLAIN plans, database/index storage, and re-execution behavior after safe deployment and initial load.",
        ],
        "final_implementation_status": "IMPLEMENTATION READY — RUNTIME VALIDATION PENDING" if failed == 0 else "IN PROGRESS",
        "next_task": "DB-03 runtime validation before initial loading; no DB-03 work performed by this task.",
    }
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"static_pass": passed, "static_fail": failed, "runtime_not_run": not_run,
        "psql_available": bool(psql), "source_hashes_match": hash_match,
        "status": report["final_implementation_status"], "report": str(REPORT_PATH.relative_to(ROOT))}, indent=2))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
