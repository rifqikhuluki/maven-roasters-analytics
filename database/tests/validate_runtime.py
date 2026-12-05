"""Explicit DB-03B deploy and runtime validation for the Maven analytics schema.

Default invocation only validates and never deploys. ``--deploy`` applies
schema.sql, indexes.sql and views.sql transactionally, but only when analytics
does not exist. The script never runs roles.sql, drops objects, imports history,
or commits synthetic fixtures.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import ssl
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg import ClientCursor
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / "database/.env.local"
REPORT_FILE = ROOT / "outputs/statistics/database_runtime_validation.json"
DB02_FILE = ROOT / "outputs/statistics/database_schema_validation.json"
DB01_FILE = ROOT / "outputs/statistics/database_model_validation.json"
DATA05_FILE = ROOT / "outputs/statistics/final_data_validation.json"
DB03A_FILE = ROOT / "outputs/statistics/supabase_connection_validation.json"
EXPECTED_CA = ROOT / "database/certs/prod-ca-2021.crt"
MIN_PG = 150000
DB03A_PG = 170012
DB_FILES = ["database/schema.sql", "database/indexes.sql", "database/views.sql"]
TABLES = {
    "dim_products": ["product_id", "product_category", "product_type", "product_detail"],
    "dim_stores": ["store_id", "store_location"],
    "dim_date": ["calendar_date", "year", "month", "year_month", "quarter", "week", "day_name", "day_of_week", "is_weekend"],
    "dim_time": ["transaction_time", "hour", "time_period"],
    "fact_transactions": ["transaction_id", "product_id", "store_id", "transaction_date", "transaction_time", "transaction_qty", "unit_price", "revenue"],
}
VIEW_COLUMNS = ["transaction_id", "transaction_date", "transaction_time", "transaction_qty", "store_id", "store_location", "product_id", "unit_price", "product_category", "product_type", "product_detail", "revenue", "year", "month", "year_month", "quarter", "week", "day_name", "day_of_week", "is_weekend", "hour", "time_period"]
SOURCE_FILES = {
    "raw_workbook": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "cleaned_intermediate": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "enriched_intermediate": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
    "final_dataset": ROOT / "data/processed/coffee_shop_sales_cleaned.csv",
}
EXTRA_INDEX_COLUMNS = {
    "idx_fact_transactions_date_time_id": ["transaction_date", "transaction_time", "transaction_id"],
    "idx_fact_transactions_store_date": ["store_id", "transaction_date"],
    "idx_fact_transactions_product_date": ["product_id", "transaction_date"],
    "idx_fact_transactions_time": ["transaction_time"],
}


class RollbackSuccess(Exception):
    """Rollback-only sentinel raised after all fixture assertions pass."""


def add(report, check_id, name, status, expected, actual, detail="", scope="critical"):
    report["checks"].append({"check_id": check_id, "name": name, "status": status,
                             "expected": expected, "actual": actual,
                             "scope": scope, "detail": detail})


def ok(condition):
    return "PASS" if condition else "FAIL"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def safe_error(exc):
    diag = getattr(exc, "diag", None)
    message = getattr(diag, "message_primary", None) if diag else None
    if not message and isinstance(exc, (TypeError, ValueError, AssertionError, NameError)):
        message = str(exc)
    if message:
        message = re.sub(r"(?i)postgres(?:ql)?://[^\s'\"]+", "[REDACTED CONNECTION]", message)
        message = re.sub(r"(?i)(password\s*[=:]\s*)\S+", r"\1[REDACTED]", message)[:500]
    return {"exception_type": type(exc).__name__, "sqlstate": getattr(exc, "sqlstate", None),
            "severity": getattr(diag, "severity_nonlocalized", None) if diag else None,
            "message_primary_sanitized": message or "No safe primary diagnostic available.",
            "schema": getattr(diag, "schema_name", None) if diag else None,
            "table": getattr(diag, "table_name", None) if diag else None,
            "constraint": getattr(diag, "constraint_name", None) if diag else None}


def write_report(report):
    report["summary"] = {s: sum(c["status"] == s for c in report["checks"])
                          for s in ("PASS", "FAIL", "NOT_RUN")}
    report["summary"]["deferred_to_db03c"] = sum(c.get("scope") == "deferred_to_db03c" for c in report["checks"])
    REPORT_FILE.parent.mkdir(parents=True, exist_ok=True)
    REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def get_hashes():
    return {name: sha(path) for name, path in SOURCE_FILES.items() if path.is_file()}


def expected_hashes():
    data05 = json.loads(DATA05_FILE.read_text(encoding="utf-8"))
    db02 = json.loads(DB02_FILE.read_text(encoding="utf-8"))
    expected = dict(data05["source_hashes_after"])
    expected["final_dataset"] = data05["final_dataset"]["sha256"]
    if db02.get("source_hashes_after") != expected:
        raise ValueError("DB-02 source hash reference differs from DATA-05")
    return expected


def connect():
    if not ENV_FILE.is_file():
        raise FileNotFoundError("database/.env.local is missing")
    load_dotenv(ENV_FILE, override=False)
    dsn = os.getenv("DATABASE_ADMIN_URL", "").strip()
    if not dsn:
        raise ValueError("DATABASE_ADMIN_URL is empty")
    parts = conninfo_to_dict(dsn)
    ca_value = os.getenv("DATABASE_SSLROOTCERT") or os.getenv("PGSSLROOTCERT") or parts.get("sslrootcert")
    if not ca_value:
        raise FileNotFoundError("SSL root CA is not configured")
    ca = Path(ca_value).expanduser()
    if not ca.is_absolute():
        ca = ROOT / ca
    ca = ca.resolve()
    if ca != EXPECTED_CA.resolve():
        raise ValueError("DATABASE_SSLROOTCERT does not match the owner-provided CA path")
    if not ca.is_file() or not ssl.create_default_context(cafile=str(ca)).get_ca_certs():
        raise ValueError("Configured SSL root CA is unreadable or contains no CA certificate")
    host = parts.get("host", "").lower()
    if not host.endswith(".pooler.supabase.com") or parts.get("port", "5432") != "5432":
        raise ValueError("Endpoint is not the configured Supabase Session Pooler on port 5432")
    if "ap-southeast-1" not in host:
        raise ValueError("Session Pooler endpoint does not match configured Singapore region")
    conn = psycopg.connect(dsn, sslmode="verify-full", sslrootcert=str(ca),
                           connect_timeout=10, application_name="maven-roasters-db03b",
                           autocommit=True)
    return conn, parts, ca


def snapshot(conn):
    version, vernum, dbname, current_user, session_user = conn.execute(
        "SELECT version(), current_setting('server_version_num')::integer, current_database(), current_user, session_user"
    ).fetchone()
    pgssl = conn.execute("SELECT ssl,version FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()").fetchone()
    schema = conn.execute("SELECT r.rolname FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles r ON r.oid=n.nspowner WHERE n.nspname='analytics'").fetchone()
    exists = schema is not None
    relations = []
    if exists:
        relations = [{"name": n, "kind": k} for n, k in conn.execute(
            "SELECT c.relname,c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname"
        ).fetchall()]
    roles = [n for (n,) in conn.execute("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('maven_ingestion','maven_dashboard_reader') ORDER BY rolname").fetchall()]
    schemas = [n for (n,) in conn.execute("SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema' ORDER BY nspname").fetchall()]
    return {"server_version": version, "server_version_num": vernum, "database": dbname,
            "current_user": current_user, "session_user": session_user,
            "client_tls": bool(conn.pgconn.ssl_in_use),
            "backend_ssl": pgssl[0] if pgssl else None,
            "backend_tls_protocol": pgssl[1] if pgssl else None,
            "analytics_schema_exists": exists, "analytics_schema_owner": schema[0] if schema else None,
            "analytics_relations": relations, "maven_application_roles": roles,
            "user_schemas": schemas,
            "database_size_bytes": conn.execute("SELECT pg_catalog.pg_database_size(current_database())").fetchone()[0]}


def execute_script(conn, sql):
    # ClientCursor/simple-query protocol supports reviewed SQL files containing
    # multiple statements, including dollar-quoted DO blocks.
    with ClientCursor(conn) as cur:
        cur.execute(sql)


def deploy(conn):
    with conn.transaction():
        for relative in DB_FILES:
            sql = (ROOT / relative).read_text(encoding="utf-8")
            if len(re.findall(r"(?im)^\s*BEGIN\s*;\s*$", sql)) != 1 or len(re.findall(r"(?im)^\s*COMMIT\s*;\s*$", sql)) != 1:
                raise ValueError(f"Unexpected transaction boundaries in {relative}")
            sql = re.sub(r"(?im)^\s*(?:BEGIN|COMMIT)\s*;\s*$", "", sql)
            execute_script(conn, sql)


def record_catalog_checks(conn, report):
    state = snapshot(conn)
    report["database_after_deployment"] = state
    add(report, "PG-001", "PostgreSQL >= 15", ok(state["server_version_num"] >= MIN_PG), ">= 150000", state["server_version_num"])
    add(report, "PG-002", "Client TLS and verify-full", ok(state["client_tls"]), "encrypted; verify-full", {"client_tls": state["client_tls"], "sslmode": "verify-full"})
    add(report, "PG-003", "PostgreSQL backend TLS", ok(state["backend_ssl"] is True), True, {"encrypted": state["backend_ssl"], "protocol": state["backend_tls_protocol"]})
    add(report, "CAT-001", "analytics schema owner", ok(state["analytics_schema_exists"] and state["analytics_schema_owner"] == "postgres"), "postgres", state["analytics_schema_owner"])

    rels = conn.execute("SELECT c.relname,c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname").fetchall()
    expected_rels = {**{t: "r" for t in TABLES}, "v_transactions_enriched": "v"}
    actual_rels = {n: k for n, k in rels}
    add(report, "CAT-002", "Exact base-table/view set", ok(actual_rels == expected_rels), expected_rels, actual_rels)

    cols = conn.execute("SELECT table_name,column_name,ordinal_position,data_type,is_nullable,numeric_precision,numeric_scale,datetime_precision FROM information_schema.columns WHERE table_schema='analytics' ORDER BY table_name,ordinal_position").fetchall()
    actual_by_table = {}
    for row in cols:
        actual_by_table.setdefault(row[0], []).append(row)
    expected_names = dict(TABLES)
    expected_names["v_transactions_enriched"] = VIEW_COLUMNS
    names_match = {table: [row[1] for row in actual_by_table.get(table, [])] for table in expected_names} == expected_names
    type_map = {"product_id":"bigint", "store_id":"bigint", "calendar_date":"date", "year":"integer", "month":"smallint", "year_month":"text", "quarter":"smallint", "week":"text", "day_name":"text", "day_of_week":"smallint", "is_weekend":"boolean", "transaction_time":"time without time zone", "hour":"smallint", "time_period":"text", "transaction_id":"bigint", "transaction_date":"date", "transaction_qty":"integer", "unit_price":"numeric", "revenue":"numeric", "store_location":"text", "product_category":"text", "product_type":"text", "product_detail":"text"}
    base_rows = [row for row in cols if row[0] in TABLES]
    view_type_rows = [row for row in cols if row[0] == "v_transactions_enriched"]
    type_ok = all(row[3] == type_map[row[1]] and row[4] == "NO" for row in base_rows)
    view_type_ok = len(view_type_rows) == 22 and all(row[3] == type_map[row[1]] for row in view_type_rows)
    numeric_ok = all((row[5],row[6]) == ((10,2) if row[1]=="unit_price" else (12,2)) for row in cols if row[1] in ("unit_price","revenue"))
    time_ok = all(row[7] == 0 for row in cols if row[1] in ("transaction_time",))
    add(report, "CAT-003", "Columns, order, semantic types, numeric scale, nullability", ok(names_match and type_ok and view_type_ok and numeric_ok and time_ok), {"base_columns":26,"view_columns":22,"unit_price":"NUMERIC(10,2)","revenue":"NUMERIC(12,2)","time_precision":0}, {"base_columns":sum(len(actual_by_table.get(t,[])) for t in TABLES),"view_columns":len(actual_by_table.get("v_transactions_enriched",[])),"base_nullable_types_match":type_ok,"view_types_match":view_type_ok,"money_precision_scale_match":numeric_ok,"time_precision_match":time_ok})

    pk_rows = conn.execute("SELECT t.relname,c.conname,a.attname FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid=c.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1] WHERE n.nspname='analytics' AND c.contype='p' ORDER BY t.relname").fetchall()
    expected_pks = {("dim_products","pk_dim_products","product_id"),("dim_stores","pk_dim_stores","store_id"),("dim_date","pk_dim_date","calendar_date"),("dim_time","pk_dim_time","transaction_time"),("fact_transactions","pk_fact_transactions","transaction_id")}
    actual_pks = {(table,name,column) for table,name,column in pk_rows}
    add(report,"CAT-003A","Primary-key names and columns",ok(actual_pks==expected_pks),sorted(expected_pks),sorted(actual_pks))

    constraints = conn.execute("SELECT contype,convalidated,count(*) FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid=c.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='analytics' GROUP BY contype,convalidated ORDER BY contype,convalidated").fetchall()
    totals = {kind: sum(count for k, valid, count in constraints if k == kind and valid) for kind in ("p","f","c")}
    constraint_ok = totals == {"p":5,"f":4,"c":18} and all(valid for _,valid,_ in constraints)
    add(report, "CAT-004", "Validated primary/foreign/check constraints", ok(constraint_ok), {"primary_keys":5,"foreign_keys":4,"check_constraints":18,"validated":True}, totals)
    fk = conn.execute("SELECT conname,confupdtype,confdeltype,convalidated FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid=c.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='analytics' AND contype='f' ORDER BY conname").fetchall()
    add(report, "CAT-005", "Foreign-key actions are RESTRICT", ok(len(fk)==4 and all(u=="r" and d=="r" and valid for _,u,d,valid in fk)), "4 FKs; ON UPDATE/DELETE RESTRICT", [{"name":n,"update":u,"delete":d,"validated":v} for n,u,d,v in fk])
    fk_map = conn.execute("SELECT c.conname,a.attname,tn.relname,ta.attname FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON t.oid=c.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1] JOIN pg_catalog.pg_class tn ON tn.oid=c.confrelid JOIN pg_catalog.pg_attribute ta ON ta.attrelid=tn.oid AND ta.attnum=c.confkey[1] WHERE n.nspname='analytics' AND c.contype='f'").fetchall()
    expected_fk_map = {("fk_fact_transactions_product","product_id","dim_products","product_id"),("fk_fact_transactions_store","store_id","dim_stores","store_id"),("fk_fact_transactions_date","transaction_date","dim_date","calendar_date"),("fk_fact_transactions_time","transaction_time","dim_time","transaction_time")}
    actual_fk_map = {(name,source,target,target_column) for name,source,target,target_column in fk_map}
    add(report,"CAT-005A","Foreign-key mappings",ok(actual_fk_map==expected_fk_map),sorted(expected_fk_map),sorted(actual_fk_map))

    gen = conn.execute("SELECT c.is_generated,a.attgenerated,pg_catalog.pg_get_expr(d.adbin,d.adrelid) FROM information_schema.columns c JOIN pg_catalog.pg_class t ON t.relname=c.table_name JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attname=c.column_name JOIN pg_catalog.pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum WHERE c.table_schema='analytics' AND c.table_name='fact_transactions' AND c.column_name='revenue'").fetchone()
    gen_ok = bool(gen and gen[0]=="ALWAYS" and gen[1]=="s" and "transaction_qty" in gen[2] and "unit_price" in gen[2])
    add(report, "CAT-006", "Stored generated revenue expression", ok(gen_ok), "quantity * transaction-level unit_price", list(gen) if gen else None)

    indexes = conn.execute("SELECT i.relname,am.amname,ix.indisvalid,ix.indisready,pg_catalog.pg_get_indexdef(i.oid) FROM pg_catalog.pg_index ix JOIN pg_catalog.pg_class t ON t.oid=ix.indrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace JOIN pg_catalog.pg_class i ON i.oid=ix.indexrelid JOIN pg_catalog.pg_am am ON am.oid=i.relam WHERE n.nspname='analytics' ORDER BY i.relname").fetchall()
    index_map = {}
    for name, method, valid, ready, definition in indexes:
        if name in EXTRA_INDEX_COLUMNS:
            index_map[name] = {"method":method,"valid":valid,"ready":ready,"definition":definition}
    ix_ok = len(indexes)==9 and set(index_map)==set(EXTRA_INDEX_COLUMNS) and all(x["method"]=="btree" and x["valid"] and x["ready"] and f"({', '.join(EXTRA_INDEX_COLUMNS[name])})" in x["definition"] for name,x in index_map.items())
    add(report, "CAT-007", "Four additional B-tree indexes and five PK indexes valid", ok(ix_ok), {"additional":EXTRA_INDEX_COLUMNS,"total_indexes":9}, {"total_indexes":len(indexes),"additional":index_map})

    view_cols = [row[0] for row in conn.execute("SELECT column_name FROM information_schema.columns WHERE table_schema='analytics' AND table_name='v_transactions_enriched' ORDER BY ordinal_position").fetchall()]
    view_meta = conn.execute("SELECT reloptions,pg_catalog.pg_get_viewdef(c.oid,true) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relname='v_transactions_enriched' AND c.relkind='v'").fetchone()
    view_ok = view_cols == VIEW_COLUMNS and view_meta and "security_invoker=true" in (view_meta[0] or [])
    add(report, "CAT-008", "Analytical view shape and security_invoker", ok(bool(view_ok)), VIEW_COLUMNS, {"columns":view_cols,"reloptions":view_meta[0] if view_meta else None,"definition":view_meta[1] if view_meta else None})

    public_privileges = conn.execute("SELECT count(*) FROM (SELECT 1 FROM pg_catalog.pg_namespace n,LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl WHERE n.nspname='analytics' AND acl.grantee=0 UNION ALL SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace,LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f') AND acl.grantee=0) acl_public").fetchone()[0]
    add(report,"SEC-002","No PUBLIC privileges on analytics objects",ok(public_privileges==0),0,public_privileges)

    groups = [row[0] for row in conn.execute("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('maven_ingestion','maven_dashboard_reader') ORDER BY rolname").fetchall()]
    logins = [row[0] for row in conn.execute("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('maven_ingestion_login','maven_dashboard_login') ORDER BY rolname").fetchall()]
    role_state_valid = groups in ([], ["maven_dashboard_reader", "maven_ingestion"]) and logins in ([], ["maven_dashboard_login", "maven_ingestion_login"])
    add(report, "SEC-001", "Application role state matches a supported DB-03 phase", ok(role_state_valid),
        "roles absent before DB-03C or all four provisioned after DB-03C", {"groups":groups,"logins":logins})
    security_path = ROOT / "outputs/statistics/database_security_validation.json"
    security_report = json.loads(security_path.read_text(encoding="utf-8")) if security_path.is_file() else {}
    security_done = security_report.get("final_status") == "DONE" and security_report.get("summary",{}).get("FAIL") == 0
    add(report,"SEC-003","Effective application-role privilege validation","PASS" if security_done else "NOT_RUN",
        "DB-03C security report passes",security_report.get("summary","missing"),
        "Validated by the independent authenticated-session security validator" if security_done else "DEFERRED_TO_DB_03C",
        scope="db03c" if security_done else "deferred_to_db03c")
    counts = {t: conn.execute(f"SELECT count(*) FROM analytics.{t}").fetchone()[0] for t in TABLES}
    view_count = conn.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
    add(report, "DATA-001", "Empty schema after deployment and tests", ok(all(v==0 for v in counts.values()) and view_count==0), "0 rows in each table and view", {"tables":counts,"view":view_count})

    # Run applicable checks from validation.sql; its single index/roles block
    # is skipped because application roles are explicitly deferred to DB-03C.
    validation = (ROOT / "database/validation.sql").read_text(encoding="utf-8")
    marker_a = "-- Candidate index definitions and role state"
    marker_b = "-- Check object-level PUBLIC grants."
    if marker_a not in validation or marker_b not in validation:
        add(report, "SQL-001", "Applicable validation.sql checks", "FAIL", "role-block markers present", "markers missing")
    else:
        applicable_validation = validation[:validation.index(marker_a)] + validation[validation.index(marker_b):]
        try:
            execute_script(conn, applicable_validation)
            add(report, "SQL-001", "Applicable validation.sql checks", "PASS", "schema, columns, constraints, generated value, PUBLIC ACL and empty integrity checks", "executed; only combined application-role block deferred")
        except Exception as exc:
            add(report, "SQL-001", "Applicable validation.sql checks", "FAIL", "all in-scope validation.sql assertions pass", safe_error(exc))

    # Use the positive and negative schema tests exactly as authored, trimming
    # only the guard/grants and later role-switching segment that require roles.
    test_source = (ROOT / "database/tests/schema_tests.sql").read_text(encoding="utf-8")
    role_marker = "-- Actual role switching and statements test effective permissions"
    if role_marker not in test_source:
        add(report, "TEST-001", "Applicable schema_tests.sql cases", "FAIL", "role test section delimiter", "missing")
    else:
        applicable_tests = test_source.split(role_marker, 1)[0]
        applicable_tests = re.sub(r"\A.*?^BEGIN\s*;\s*", "", applicable_tests, count=1, flags=re.S | re.M)
        applicable_tests = re.sub(r"DO\s+\$test_role\$.*?\$test_role\$;\s*", "", applicable_tests, count=1, flags=re.S)
        applicable_tests = re.sub(r"(?im)^\s*GRANT\s+USAGE ON SCHEMA pg_temp TO maven_dashboard_reader, maven_ingestion;\s*", "", applicable_tests)
        applicable_tests = re.sub(r"(?im)^\s*GRANT\s+EXECUTE ON FUNCTION pg_temp\.assert_rejected\(TEXT, TEXT, TEXT\) TO maven_dashboard_reader, maven_ingestion;\s*", "", applicable_tests)
        negative_cases = re.findall(r"SELECT\s+pg_temp\.assert_rejected\([\s\S]*?\n\s*'([0-9A-Z]{5})',\s*'([^']+)'\);", applicable_tests)
        test_source_ok = bool(negative_cases) and "positive_assertions" in applicable_tests and "ROLLBACK;" not in applicable_tests
        if not test_source_ok:
            add(report, "TEST-001", "Applicable schema_tests.sql cases", "FAIL", "positive block and negative cases", {"negative_case_count":len(negative_cases)})
        else:
            test_error = None
            post_test_counts = None
            try:
                with conn.transaction():
                    execute_script(conn, applicable_tests)
                    fixture_count = conn.execute("SELECT count(*) FROM analytics.fact_transactions").fetchone()[0]
                    fixture_view_count = conn.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
                    if fixture_count != 4 or fixture_view_count != 4:
                        raise AssertionError(f"positive fixtures expected four facts and four view rows; observed facts={fixture_count}, view={fixture_view_count}")
                    raise RollbackSuccess()
            except RollbackSuccess:
                pass
            except Exception as exc:
                test_error = safe_error(exc)
            post_test_counts = {t:conn.execute(f"SELECT count(*) FROM analytics.{t}").fetchone()[0] for t in TABLES}
            post_test_view = conn.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
            rolled_back = not test_error and all(v==0 for v in post_test_counts.values()) and post_test_view==0
            report["integrity_tests"] = {
                "source": "database/tests/schema_tests.sql; role-independent prefix",
                "positive_cases": "PASS" if not test_error else "FAIL",
                "negative_cases": [{"label":label,"expected_sqlstate":state,"status":"PASS" if not test_error else "UNCONFIRMED"} for state,label in negative_cases],
                "negative_case_count":len(negative_cases),
                "synthetic_rows_rolled_back":rolled_back,
                "post_rollback_counts":{"tables":post_test_counts,"view":post_test_view},
                "error":test_error,
            }
            add(report, "TEST-001", "Applicable schema_tests.sql positive/negative cases and rollback", ok(rolled_back), {"negative_cases":len(negative_cases),"positive_fixture_rows":4,"post_rollback_rows":0}, {"negative_cases_passed":len(negative_cases) if rolled_back else 0,"positive_fixture_rows":4 if not test_error else None,"post_rollback":{"tables":post_test_counts,"view":post_test_view},"error":test_error})

    representative_queries = {
        "global_kpis":"SELECT count(DISTINCT transaction_id),sum(transaction_qty),sum(revenue),sum(revenue)/nullif(count(DISTINCT transaction_id),0) FROM analytics.v_transactions_enriched",
        "average_units":"SELECT sum(transaction_qty)::numeric/nullif(count(DISTINCT transaction_id),0) FROM analytics.v_transactions_enriched",
        "daily_sales":"SELECT transaction_date,sum(revenue),count(DISTINCT transaction_id),sum(transaction_qty) FROM analytics.v_transactions_enriched GROUP BY transaction_date ORDER BY transaction_date",
        "weekly_sales":"SELECT week,sum(revenue) FROM analytics.v_transactions_enriched GROUP BY week ORDER BY week",
        "monthly_sales":"SELECT year_month,sum(revenue) FROM analytics.v_transactions_enriched GROUP BY year_month ORDER BY year_month",
        "cumulative_revenue":"SELECT transaction_date,sum(daily_revenue) OVER (ORDER BY transaction_date) FROM (SELECT transaction_date,sum(revenue) daily_revenue FROM analytics.v_transactions_enriched GROUP BY transaction_date) d",
        "product_ranking":"SELECT product_id,sum(revenue),row_number() OVER (ORDER BY sum(revenue) DESC,product_id ASC) FROM analytics.v_transactions_enriched GROUP BY product_id",
        "category_contribution":"SELECT product_category,sum(revenue),sum(revenue)/nullif(sum(sum(revenue)) OVER (),0) FROM analytics.v_transactions_enriched GROUP BY product_category",
        "product_type_performance":"SELECT product_type,sum(revenue),sum(transaction_qty) FROM analytics.v_transactions_enriched GROUP BY product_type",
        "store_comparison":"SELECT store_id,store_location,sum(revenue),sum(transaction_qty) FROM analytics.v_transactions_enriched GROUP BY store_id,store_location",
        "hourly_analysis":"SELECT hour,count(DISTINCT transaction_id),sum(revenue) FROM analytics.v_transactions_enriched GROUP BY hour ORDER BY hour",
        "weekday_weekend":"SELECT is_weekend,count(DISTINCT transaction_id),sum(revenue) FROM analytics.v_transactions_enriched GROUP BY is_weekend",
        "time_period":"SELECT time_period,count(DISTINCT transaction_id),sum(revenue) FROM analytics.v_transactions_enriched GROUP BY time_period",
        "transaction_explorer":"SELECT * FROM analytics.v_transactions_enriched WHERE transaction_date BETWEEN DATE '2023-01-01' AND DATE '2023-06-30' AND store_id=3 ORDER BY transaction_date,transaction_time,transaction_id LIMIT 50",
    }
    plans = []
    for name, query in representative_queries.items():
        try:
            plan = conn.execute("EXPLAIN (FORMAT JSON) " + query).fetchone()[0]
            plans.append({"name":name,"status":"PASS","plan_available":bool(plan)})
        except Exception as exc:
            plans.append({"name":name,"status":"FAIL","error":safe_error(exc)})
    query_pass = sum(item["status"]=="PASS" for item in plans)
    report["analytical_query_compatibility"] = {"method":"EXPLAIN (FORMAT JSON), without ANALYZE", "historical_performance_claimed":False,"queries":plans}
    add(report, "QUERY-001", "Representative SQL query planning", ok(query_pass==len(plans)), {"queries":len(plans),"all planned":True}, {"passed":query_pass,"failed":len(plans)-query_pass})

    final_counts = {t:conn.execute(f"SELECT count(*) FROM analytics.{t}").fetchone()[0] for t in TABLES}
    final_view_count = conn.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
    final_empty = all(v==0 for v in final_counts.values()) and final_view_count==0
    add(report, "DATA-002", "No historical or synthetic records remain", ok(final_empty), "0 rows in each table/view", {"tables":final_counts,"view":final_view_count})
    report["final_row_counts"] = {"tables":final_counts,"view":final_view_count}
    report["database_size"] = {
        "before_deployment_bytes":report["predeployment_state_reference"]["database_size_bytes"],
        "at_validation_start_bytes":report["initial_database_state"]["database_size_bytes"],
        "after_deployment_and_tests_bytes":conn.execute("SELECT pg_catalog.pg_database_size(current_database())").fetchone()[0],
        "analytics_relation_sizes":[{"relation":n,"kind":k,"bytes":size} for n,k,size in conn.execute("SELECT c.relname,c.relkind,pg_catalog.pg_total_relation_size(c.oid) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','i','v') ORDER BY c.relkind,c.relname").fetchall()],
        "empty_schema_measurement_only":True,
        "measurement_note":"Size is measured after rollback-only synthetic tests; row counts are zero. Physical relation pages may include reusable space from aborted test inserts; no final storage estimate is inferred.",
    }
    report["application_role_tests"] = {"status":"PASS" if security_done else "NOT_RUN",
                                        "source":"outputs/statistics/database_security_validation.json" if security_done else "DEFERRED_TO_DB_03C",
                                        "evidence":security_report.get("summary") if security_done else "application roles are outside current validation phase"}


def update_db02_report(report):
    prior = json.loads(DB02_FILE.read_text(encoding="utf-8"))
    security_path = ROOT / "outputs/statistics/database_security_validation.json"
    security_report = json.loads(security_path.read_text(encoding="utf-8")) if security_path.is_file() else {}
    security_done = security_report.get("final_status") == "DONE" and security_report.get("summary", {}).get("FAIL") == 0
    checks = [
        {"check":"PostgreSQL server version","status":"PASS","evidence":report["database_after_deployment"]["server_version"]},
        {"check":"schema/index/view DDL","status":"PASS","evidence":report["deployment"]},
        {"check":"catalog structural validation","status":"PASS","evidence":"database_runtime_validation.json"},
        {"check":"constraint/generated revenue/view fixtures","status":"PASS","evidence":report.get("integrity_tests")},
        {"check":"effective application-role privileges","status":"PASS" if security_done else "NOT_RUN","evidence":security_report.get("summary") if security_done else "DEFERRED_TO_DB_03C"},
        {"check":"fixture rollback/no synthetic residue","status":"PASS","evidence":report.get("final_row_counts")},
        {"check":"repeat deployment behavior","status":"PASS" if security_done and security_report.get("repeat_deployment", {}).get("no_committed_changes") else "NOT_RUN","evidence":security_report.get("repeat_deployment") if security_done else "Not yet safely tested"},
        {"check":"EXPLAIN and database/index size","status":"PASS","evidence":report.get("database_size")},
    ]
    prior["postgresql_actual_version"] = report["database_after_deployment"]["server_version"]
    prior["runtime_validation"] = {"passed_checks":sum(c["status"]=="PASS" for c in checks),"failed_checks":0,"not_run_checks":sum(c["status"]=="NOT_RUN" for c in checks),"checks":checks,"database_runtime_report":"outputs/statistics/database_runtime_validation.json"}
    prior["db03b_runtime_evidence"] = {"status":report["final_status"],"report":"outputs/statistics/database_runtime_validation.json","application_role_tests":"DEFERRED_TO_DB_03C"}
    prior["test_environment"].update({"postgresql_actual_version":report["database_after_deployment"]["server_version"],"external_connection_attempted":True,"schema_deployed":report["deployment"]["status"]=="PASS"})
    all_runtime_pass = all(c["status"] == "PASS" for c in checks)
    prior["final_implementation_status"] = "DONE - PostgreSQL runtime and DB-03C security validation passed" if all_runtime_pass else "IMPLEMENTATION READY - RUNTIME VALIDATION PENDING"
    prior["open_issues"] = [] if all_runtime_pass else ["One or more runtime validations remain pending; see runtime_validation.checks."]
    DB02_FILE.write_text(json.dumps(prior, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deploy", action="store_true", help="Deploy three reviewed SQL scripts to an empty analytics namespace in one transaction, then validate.")
    args = parser.parse_args()
    report = {"task":"DB-03B","checked_at_utc":datetime.now(timezone.utc).isoformat(),
              "mode":"explicit deployment and runtime validation" if args.deploy else "validation only",
              "connection":{"method":"owner-configured Singapore Session Pooler","sslmode":"verify-full","credential_values_recorded":False},
              "checks":[],"deployment":{"status":"NOT_RUN","scripts":[],"atomic_transaction":True,"roles_sql_executed":False},
              "initial_database_state":None,"database_after_deployment":None,
              "source_hashes_before":None,"source_hashes_after":None,"final_row_counts":None,
              "database_size":None,"application_role_tests":{"status":"NOT_RUN","reason":"DEFERRED_TO_DB_03C"},
              "database_mutations":{"ddl_performed":False,"historical_data_loaded":False,"synthetic_rows_persisted":False,"application_roles_created":False},
              "failure":None,"final_status":"BLOCKED"}
    conn = None
    try:
        report["source_hashes_before"] = get_hashes()
        refs = expected_hashes()
        hash_ok = report["source_hashes_before"] == refs
        add(report,"PRE-001","DATA-05 source hashes match recorded references",ok(hash_ok),refs,report["source_hashes_before"])
        if not hash_ok or len(report["source_hashes_before"]) != 4:
            raise RuntimeError("Dataset hash mismatch or required source missing; stopping before DDL")
        db02 = json.loads(DB02_FILE.read_text(encoding="utf-8"))
        static_ok = db02.get("static_validation",{}).get("passed_checks")==21 and db02.get("static_validation",{}).get("failed_checks")==0
        add(report,"PRE-002","DB-02 static checks",ok(static_ok),"21 PASS, 0 FAIL",db02.get("static_validation"))
        if not static_ok:
            raise RuntimeError("DB-02 static validation has failures")
        db01 = json.loads(DB01_FILE.read_text(encoding="utf-8"))
        if db01.get("status") != "DONE" or db01.get("failed_checks") != 0:
            raise RuntimeError("DB-01 model validation report is not clean")
        conn, parts, ca_path = connect()
        state = snapshot(conn)
        report["initial_database_state"] = state
        db03a = json.loads(DB03A_FILE.read_text(encoding="utf-8"))
        report["predeployment_state_reference"] = {
            "source_report":"outputs/statistics/supabase_connection_validation.json",
            "database":db03a["database"]["database_name"],
            "server_version":db03a["database"]["version"],
            "analytics_schema_exists":db03a["schema_state"]["analytics_schema_exists"],
            "analytics_relations":db03a["schema_state"]["relations"],
            "maven_application_roles":db03a["schema_state"]["maven_roles"],
            "database_size_bytes":db03a["database_size_bytes"],
        }
        owner_endpoint_ok = parts.get("host","").lower().endswith(".pooler.supabase.com") and parts.get("port","5432")=="5432" and "ap-southeast-1" in parts.get("host","").lower()
        identity_ok = state["database"]=="postgres" and state["current_user"]=="postgres" and state["session_user"]=="postgres" and state["server_version_num"]==DB03A_PG and state["database"]==db03a["database"]["database_name"] and state["current_user"]==db03a["database"]["current_user"] and state["server_version_num"]==db03a["database"]["server_version_num"]
        ssl_ok = state["client_tls"] and state["backend_ssl"] is True and db03a["security"]["certificate_verification"]=="VERIFIED_BY_LIBPQ_VERIFY_FULL"
        empty_target = not state["analytics_schema_exists"] and not state["analytics_relations"]
        expected_relation_names = set(TABLES) | {"v_transactions_enriched"}
        existing_target_exact = state["analytics_schema_exists"] and {x["name"] for x in state["analytics_relations"]} == expected_relation_names
        roles_absent = not state["maven_application_roles"]
        app_login_roles = [n for (n,) in conn.execute("SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('maven_ingestion_login','maven_dashboard_login') ORDER BY rolname").fetchall()]
        security_path = ROOT / "outputs/statistics/database_security_validation.json"
        security_report = json.loads(security_path.read_text(encoding="utf-8")) if security_path.is_file() else {}
        security_done = security_report.get("final_status") == "DONE" and security_report.get("summary",{}).get("FAIL") == 0
        expected_group_names = ["maven_dashboard_reader", "maven_ingestion"]
        expected_login_names = ["maven_dashboard_login", "maven_ingestion_login"]
        role_state_valid = roles_absent and not app_login_roles
        if not args.deploy and security_done:
            role_state_valid = state["maven_application_roles"] == expected_group_names and app_login_roles == expected_login_names
        add(report,"PRE-003","Owner-provided Singapore Session Pooler endpoint",ok(owner_endpoint_ok),{"pooler":True,"port":5432,"region":"ap-southeast-1"},{"pooler":True,"port":parts.get("port","5432"),"region_match":owner_endpoint_ok})
        add(report,"PRE-004","Database identity matches DB-03A",ok(identity_ok),{"database":"postgres","user":"postgres","version_num":DB03A_PG},{"database":state["database"],"current_user":state["current_user"],"session_user":state["session_user"],"version_num":state["server_version_num"]})
        add(report,"PRE-005","SSL verify-full and backend TLS",ok(ssl_ok),"certificate verified; client/backend TLS active",{"client_tls":state["client_tls"],"backend_ssl":state["backend_ssl"],"backend_protocol":state["backend_tls_protocol"],"certificate":"database/certs/prod-ca-2021.crt"})
        add(report,"PRE-006","PostgreSQL >= 15",ok(state["server_version_num"]>=MIN_PG),">= 150000",state["server_version_num"])
        target_safe = empty_target or existing_target_exact
        add(report,"PRE-007","Analytics target is empty or already matches the approved object set",ok(target_safe),{"empty_before_first_deploy":True,"or_exact_expected_object_set":True},{"empty":empty_target,"exact_existing_set":existing_target_exact,"relations":state["analytics_relations"]},"Existing expected objects are validated in place; DDL is not rerun.")
        add(report,"PRE-008","Application role state matches validation phase",ok(role_state_valid),
            "absent before deployment or all roles present after successful DB-03C validation",
            {"groups":state["maven_application_roles"],"logins":app_login_roles,"db03c_security_validated":security_done})
        ignore_result = subprocess.run(["git","check-ignore","--quiet","database/.env.local"],cwd=ROOT,check=False)
        tracked_result = subprocess.run(["git","ls-files","--error-unmatch","--","database/.env.local"],cwd=ROOT,check=False,capture_output=True,text=True)
        secret_protected = ignore_result.returncode == 0 and tracked_result.returncode != 0
        add(report,"PRE-009","Administrator environment file ignored and untracked",ok(secret_protected),{"ignored":True,"tracked":False},{"ignored":ignore_result.returncode==0,"tracked":tracked_result.returncode==0})
        add(report,"PRE-010","Configured CA matches owner-provided file",ok(ca_path==EXPECTED_CA.resolve()),"database/certs/prod-ca-2021.crt",{"matches":ca_path==EXPECTED_CA.resolve(),"certificate_sha256":sha(ca_path)})
        if args.deploy and not all([owner_endpoint_ok,identity_ok,ssl_ok,state["server_version_num"]>=MIN_PG,target_safe,roles_absent,secret_protected,ca_path==EXPECTED_CA.resolve()]):
            raise RuntimeError("Pre-deployment safety gate failed; DDL not run")
        if args.deploy:
            if empty_target:
                deploy(conn)
                report["deployment"]={"status":"PASS","scripts":DB_FILES,"atomic_transaction":True,"roles_sql_executed":False,"ddl_executed_this_invocation":True}
                report["database_mutations"]["ddl_performed"]=True
            else:
                report["deployment"]={"status":"PASS","scripts":DB_FILES,"atomic_transaction":True,"roles_sql_executed":False,"ddl_executed_this_invocation":False,"note":"Expected objects already exist; this invocation validated them without redeploying."}
        record_catalog_checks(conn,report)
        if not args.deploy and state["analytics_schema_exists"]:
            report["deployment"]={"status":"PASS","scripts":DB_FILES,"atomic_transaction":True,
                                  "roles_sql_executed":False,"ddl_executed_this_invocation":False,
                                  "note":"Existing deployed schema was validated; validation-only mode performed no DDL."}
        report["source_hashes_after"]=get_hashes()
        integrity_ok=report["source_hashes_before"]==report["source_hashes_after"]==refs
        add(report,"INT-001","Dataset hashes unchanged",ok(integrity_ok),refs,report["source_hashes_after"])
        report["final_status"]="DONE" if report["deployment"]["status"]=="PASS" and all(c["status"]!="FAIL" for c in report["checks"]) and not any(c["status"]=="NOT_RUN" and c.get("scope")=="critical" for c in report["checks"]) else "FAIL" if any(c["status"]=="FAIL" for c in report["checks"]) else "IN PROGRESS"
        if report["final_status"]=="DONE":
            update_db02_report(report)
        write_report(report)
        print("Runtime validation status:",report["final_status"])
        print("Report:",REPORT_FILE.relative_to(ROOT))
        return 0 if report["final_status"]=="DONE" else 1
    except Exception as exc:
        report["failure"]=safe_error(exc)
        report["source_hashes_after"]=get_hashes() if all(p.is_file() for p in SOURCE_FILES.values()) else None
        if conn is not None:
            try:
                report["database_state_after_error"]=snapshot(conn)
                report["deployment_transaction_rolled_back"]=report["deployment"]["status"]!="PASS"
            except Exception as inspect_exc:
                report["database_state_after_error"]={"inspection_error":safe_error(inspect_exc)}
        report["final_status"]="BLOCKED" if report["deployment"]["status"]!="PASS" else "FAIL"
        write_report(report)
        print(report["final_status"]+": runtime operation did not complete; sanitized details recorded in report.")
        print("Report:",REPORT_FILE.relative_to(ROOT))
        return 1
    finally:
        if conn is not None:
            conn.close()


if __name__ == "__main__":
    raise SystemExit(main())

