"""Explicit, dry-run-by-default initial loader for the historical dataset."""
from __future__ import annotations

import argparse
import csv
import json
import platform
import hashlib
import sys
import subprocess
import time
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict

from .config import CA_FILE, ENV_FILE, ROOT, SOURCE, connection
from .extract import extract_and_validate, sha256_file
from .load import load_atomically
from .reconcile import counts, reconcile

REPORT = ROOT / "outputs/statistics/initial_load_report.json"
RECONCILIATION = ROOT / "outputs/statistics/database_data_reconciliation.json"
STORAGE = ROOT / "outputs/statistics/database_storage_report.json"
KPI_CSV = ROOT / "outputs/statistics/database_kpi_reconciliation.csv"
BASELINE = ROOT / "outputs/statistics/kpi_baseline.json"
LINEAGE_FILES = {
    "raw_workbook": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "cleaned_intermediate": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "enriched_intermediate": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
    "final_dataset": SOURCE,
}
LINEAGE_EXPECTED = {
    "raw_workbook": "287d06d19f7a832d48f1deea7b149836fb32d591010f060bdcf8d1959653bfe1",
    "cleaned_intermediate": "152a27a32035680a26a5327f5d1d3fad9552fd32b98a89a816bec08b8c093eb4",
    "enriched_intermediate": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
    "final_dataset": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
}


def _database_snapshot(variable):
    with connection(variable) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, session_user, current_setting('server_version'), current_setting('server_version_num')::int, pg_database_size(current_database())")
            identity = cur.fetchone()
            current_counts = counts(cur)
            cur.execute("SELECT current_setting('max_wal_size', true), pg_size_pretty(pg_database_size(current_database()))")
            wal, pretty = cur.fetchone()
            cur.execute("SELECT c.relname, pg_relation_size(c.oid), coalesce(sum(pg_relation_size(i.indexrelid)),0), pg_total_relation_size(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_index i ON i.indrelid=c.oid WHERE n.nspname='analytics' AND c.relkind='r' GROUP BY c.oid,c.relname ORDER BY c.relname")
            relation_sizes = [{"relation": a, "table_bytes": int(b), "index_bytes": int(c), "total_bytes": int(d)} for a,b,c,d in cur.fetchall()]
            cur.execute("SELECT ssl, version FROM pg_stat_ssl WHERE pid=pg_backend_pid()")
            ssl = cur.fetchone()
            cur.execute("SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname")
            relation_catalog = cur.fetchall()
            cur.execute("SELECT count(*) FILTER (WHERE table_name <> 'v_transactions_enriched'),count(*) FILTER (WHERE table_name = 'v_transactions_enriched') FROM information_schema.columns WHERE table_schema='analytics'")
            column_counts = cur.fetchone()
            cur.execute("SELECT count(*) FILTER (WHERE contype='p'),count(*) FILTER (WHERE contype='f'),count(*) FILTER (WHERE contype='c' AND convalidated) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='analytics'")
            constraint_counts = cur.fetchone()
            cur.execute("SELECT count(*) FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='analytics' AND i.indisvalid AND NOT i.indisprimary")
            additional_indexes = cur.fetchone()[0]
            cur.execute("SELECT is_generated,generation_expression,data_type,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema='analytics' AND table_name='fact_transactions' AND column_name='revenue'")
            generated_revenue = cur.fetchone()
    expected_relations = {"dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions", "v_transactions_enriched"}
    actual_relations = {r[0] for r in relation_catalog}
    schema_validation = {
        "relation_names_match": actual_relations == expected_relations,
        "relation_kinds": {r[0]: r[1] for r in relation_catalog},
        "base_table_columns": column_counts[0], "view_columns": column_counts[1],
        "primary_keys": constraint_counts[0], "foreign_keys": constraint_counts[1],
        "validated_check_constraints": constraint_counts[2], "additional_valid_indexes": additional_indexes,
        "generated_revenue": None if generated_revenue is None else {
            "is_generated": generated_revenue[0], "expression": generated_revenue[1],
            "data_type": generated_revenue[2], "precision": generated_revenue[3], "scale": generated_revenue[4]},
    }
    schema_validation["passed"] = (schema_validation["relation_names_match"] and column_counts == (26,22)
        and constraint_counts == (5,4,18) and additional_indexes == 4 and generated_revenue is not None
        and generated_revenue[0] == "ALWAYS" and generated_revenue[3:] == (12,2)
        and relation_catalog[-1][0] == "v_transactions_enriched")
    return {"database": identity[0], "current_user": identity[1], "session_user": identity[2],
            "postgresql_version": identity[3], "server_version_num": identity[4],
            "database_size_bytes": identity[5], "database_size_pretty": pretty,
            "max_wal_size_setting": wal, "relation_counts": current_counts,
            "relation_sizes": relation_sizes, "backend_ssl": bool(ssl and ssl[0]),
            "backend_tls_protocol": ssl[1] if ssl else None, "schema_validation": schema_validation}


def _write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")


def _lineage_hashes():
    result = {}
    for name, path in LINEAGE_FILES.items():
        h = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                h.update(block)
        result[name] = h.hexdigest()
    return result


def _kpi_reconciliation():
    """Recompute core global, monthly, store, operational, and ranking references."""
    baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
    actual_rows = []
    with connection("DATABASE_READONLY_URL") as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT count(DISTINCT transaction_id),sum(transaction_qty),sum(revenue),min(transaction_date),max(transaction_date),count(DISTINCT product_id),count(DISTINCT store_id),count(DISTINCT product_category),count(DISTINCT product_type) FROM analytics.v_transactions_enriched")
            g = cur.fetchone()
            global_values = {
                "total_transactions": (g[0], baseline["global_kpis"]["total_transactions"]),
                "total_units_sold": (g[1], baseline["global_kpis"]["total_units_sold"]),
                "total_revenue_usd": (f"{g[2]:.2f}", baseline["global_kpis"]["total_revenue_usd"]),
                "active_products": (g[5], baseline["global_kpis"]["active_products"]),
                "active_stores": (g[6], baseline["global_kpis"]["active_stores"]),
                "active_categories": (g[7], baseline["global_kpis"]["active_categories"]),
                "active_product_types": (g[8], baseline["global_kpis"]["active_product_types"]),
            }
            days = (g[4] - g[3]).days + 1
            global_values["calendar_days"] = (days, baseline["data_coverage"]["calendar_days"])
            global_values["average_transaction_value_usd"] = (f"{(g[2] / g[0]):.2f}", baseline["global_kpis"]["average_transaction_value_usd"])
            global_values["average_units_per_transaction"] = (round(g[1] / g[0], 4), baseline["global_kpis"]["average_units_per_transaction"])
            global_values["average_daily_revenue_usd"] = (f"{(g[2] / days):.2f}", baseline["global_kpis"]["average_daily_revenue_usd"])
            global_values["average_daily_transactions"] = (round(g[0] / days, 4), round(baseline["global_kpis"]["average_daily_transactions"], 4))
            for name, (actual, expected) in global_values.items():
                actual_rows.append((f"global.{name}", str(expected), str(actual), "PASS" if str(actual) == str(expected) else "FAIL"))
            cur.execute("SELECT year_month,count(DISTINCT transaction_id),sum(transaction_qty),sum(revenue) FROM analytics.v_transactions_enriched GROUP BY year_month ORDER BY year_month")
            monthly = cur.fetchall()
            for actual, expected in zip(monthly, baseline["monthly_aggregates"]):
                for metric, av, ev in (("transactions", actual[1], expected["transactions"]), ("units", actual[2], expected["units"]), ("revenue_usd", f"{actual[3]:.2f}", expected["revenue_usd"])):
                    actual_rows.append((f"month.{actual[0]}.{metric}", str(ev), str(av), "PASS" if str(av) == str(ev) else "FAIL"))
            cur.execute("SELECT store_id,store_location,count(DISTINCT transaction_id),sum(transaction_qty),sum(revenue) FROM analytics.v_transactions_enriched GROUP BY store_id,store_location ORDER BY store_id")
            stores = cur.fetchall()
            for actual, expected in zip(stores, baseline["store_aggregates"]):
                for metric, av, ev in (("transactions", actual[2], expected["transactions"]), ("units", actual[3], expected["units"]), ("revenue_usd", f"{actual[4]:.2f}", expected["revenue_usd"])):
                    actual_rows.append((f"store.{actual[0]}.{metric}", str(ev), str(av), "PASS" if str(av) == str(ev) else "FAIL"))
            cur.execute("SELECT hour,count(DISTINCT transaction_id) FROM analytics.v_transactions_enriched GROUP BY hour ORDER BY count(DISTINCT transaction_id) DESC,hour")
            peak = cur.fetchone()
            actual_rows.append(("operational.peak_hour", f"{baseline['global_kpis']['peak_hour']['hours'][0]}:{baseline['global_kpis']['peak_hour']['transaction_count']}", f"{peak[0]}:{peak[1]}", "PASS" if (peak[0],peak[1]) == (baseline["global_kpis"]["peak_hour"]["hours"][0],baseline["global_kpis"]["peak_hour"]["transaction_count"]) else "FAIL"))
            cur.execute("SELECT product_id,sum(transaction_qty) units,sum(revenue) revenue FROM analytics.v_transactions_enriched GROUP BY product_id ORDER BY sum(transaction_qty) DESC,product_id LIMIT 1")
            best = cur.fetchone()
            best_selling = baseline["product_rankings"]["best_selling_product"]
            actual_rows.append(("product.top_quantity", f"{best_selling['product_id']}:{best_selling['units']}", f"{best[0]}:{best[1]}", "PASS" if (best[0],best[1]) == (best_selling["product_id"],best_selling["units"]) else "FAIL"))
            cur.execute("SELECT product_id,sum(revenue) revenue FROM analytics.v_transactions_enriched GROUP BY product_id ORDER BY sum(revenue) DESC,product_id LIMIT 1")
            best_revenue = cur.fetchone()
            highest_revenue = baseline["product_rankings"]["highest_revenue_product"]
            actual_rows.append(("product.top_revenue", f"{highest_revenue['product_id']}:{highest_revenue['revenue_usd']}", f"{best_revenue[0]}:{best_revenue[1]:.2f}", "PASS" if (best_revenue[0],f"{best_revenue[1]:.2f}") == (highest_revenue["product_id"],highest_revenue["revenue_usd"]) else "FAIL"))
            cur.execute("SELECT product_category,sum(revenue) FROM analytics.v_transactions_enriched GROUP BY product_category ORDER BY sum(revenue) DESC,product_category LIMIT 1")
            top_category = cur.fetchone()
            expected_category = baseline["category_performance"][0]
            actual_rows.append(("category.top_revenue", f"{expected_category['product_category']}:{expected_category['revenue_usd']}", f"{top_category[0]}:{top_category[1]:.2f}", "PASS" if (top_category[0],f"{top_category[1]:.2f}") == (expected_category["product_category"],expected_category["revenue_usd"]) else "FAIL"))
            cur.execute("SELECT store_location,sum(revenue) FROM analytics.v_transactions_enriched GROUP BY store_location ORDER BY store_location")
            store_amounts = cur.fetchall()
            for row in store_amounts:
                expected_revenue = next(x["revenue_usd"] for x in baseline["store_aggregates"] if x["store_location"] == row[0])
                actual_revenue = f"{row[1]:.2f}"
                actual_rows.append((f"store.{row[0]}.revenue", expected_revenue, actual_revenue, "PASS" if actual_revenue == expected_revenue else "FAIL"))
            cur.execute("SELECT time_period,sum(revenue) FROM analytics.v_transactions_enriched GROUP BY time_period ORDER BY time_period")
            time_amounts = cur.fetchall()
            expected_period = baseline["operational_aggregates"]["time_periods"]
            for row in time_amounts:
                expected_revenue = next(x["revenue_usd"] for x in expected_period if x["time_period"] == row[0])
                actual_revenue = f"{row[1]:.2f}"
                actual_rows.append((f"time_period.{row[0]}.revenue", expected_revenue, actual_revenue, "PASS" if actual_revenue == expected_revenue else "FAIL"))
            cur.execute("SELECT sum(revenue) FILTER (WHERE year_month='2023-05'),sum(revenue) FILTER (WHERE year_month='2023-06') FROM analytics.v_transactions_enriched")
            may, june = cur.fetchone()
            growth = (june - may) / may * 100
            expected_growth = Decimal(str(baseline["monthly_aggregates"][-1]["revenue_growth_pct"]))
            actual_rows.append(("growth.2023-06_vs_2023-05_pct", str(expected_growth), f"{growth:.6f}", "PASS" if abs(growth - expected_growth) < Decimal("0.000001") else "FAIL"))
    KPI_CSV.parent.mkdir(parents=True, exist_ok=True)
    with KPI_CSV.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream); writer.writerow(("metric", "expected", "actual", "status")); writer.writerows(actual_rows)
    return {"checks": len(actual_rows), "passed": sum(r[3]=="PASS" for r in actual_rows), "failed": sum(r[3]=="FAIL" for r in actual_rows), "rows": actual_rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--load", action="store_true", help="Lakukan initial load eksplisit; tanpa flag hanya dry-run.")
    action.add_argument("--reconcile-only", action="store_true", help="Rekonsiliasi penuh memakai login dashboard SELECT-only tanpa koneksi tulis.")
    args = parser.parse_args()
    prior_report = json.loads(REPORT.read_text(encoding="utf-8")) if REPORT.is_file() else None
    total_started = time.perf_counter()
    report = {"task": "ETL-01", "started_at_utc": datetime.now(timezone.utc).isoformat(),
              "mode": "read_only_reconciliation" if args.reconcile_only else "initial_load" if args.load else "dry_run", "status": "IN_PROGRESS", "checks": []}
    hashes_before = _lineage_hashes()
    if hashes_before != LINEAGE_EXPECTED:
        raise RuntimeError("Hash lineage DATA-05 tidak cocok; tidak ada perubahan database dilakukan")
    src_hash_before = hashes_before["final_dataset"]
    if not ENV_FILE.is_file() or not CA_FILE.is_file():
        raise RuntimeError("Environment credential atau CA tidak tersedia")
    source, extracted = extract_and_validate()
    stats = extracted["stats"]
    report["source"] = stats
    if args.reconcile_only:
        started = time.perf_counter()
        post = _database_snapshot("DATABASE_READONLY_URL")
        if post["current_user"] != "maven_dashboard_login":
            raise RuntimeError("Read-only reconciliation tidak terhubung sebagai dashboard login")
        expected_counts = {"dim_products": stats["products"], "dim_stores": stats["stores"], "dim_date": stats["dates"], "dim_time": stats["times"], "fact_transactions": stats["rows"], "v_transactions_enriched": stats["rows"]}
        with connection("DATABASE_READONLY_URL") as conn:
            with conn.cursor() as cur:
                evidence = reconcile(cur, extracted["source_rows"], expected_counts)
        kpi = _kpi_reconciliation()
        if not post["schema_validation"]["passed"] or not evidence["passed"] or kpi["failed"]:
            report["status"] = "READ_ONLY_RECONCILIATION_FAILED"
        else:
            report["status"] = "READ_ONLY_RECONCILIATION_PASSED"
        report["read_only_reconciliation"] = evidence
        report["kpi_reconciliation"] = {k: v for k, v in kpi.items() if k != "rows"}
        report["dashboard_database"] = post
        report["timings_seconds"] = {**stats.get("timings_seconds", {}),
                                     "extract_validation": stats["extract_validation_seconds"],
                                     "read_only_reconciliation": round(time.perf_counter() - started, 3)}
        hashes_after = _lineage_hashes()
        if hashes_after != hashes_before:
            raise RuntimeError("Salah satu file dataset berubah selama read-only reconciliation")
        report["source_hashes_before"] = hashes_before
        report["source_hashes_after"] = hashes_after
        report["summary"] = {"PASS": 4 if report["status"] == "READ_ONLY_RECONCILIATION_PASSED" else 0, "FAIL": 0 if report["status"] == "READ_ONLY_RECONCILIATION_PASSED" else 4, "WARNING": 0, "NOT_RUN": 0, "total_checks": 4}
        report["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
        existing = json.loads(REPORT.read_text(encoding="utf-8")) if REPORT.is_file() else {}
        existing["final_read_only_reconciliation"] = report["read_only_reconciliation"]
        existing["final_read_only_reconciliation_status"] = report["status"]
        existing["final_read_only_kpi_summary"] = report["kpi_reconciliation"]
        existing["final_runtime_schema_validation"] = post["schema_validation"]
        _write(REPORT, existing)
        prior_reconciliation = json.loads(RECONCILIATION.read_text(encoding="utf-8")) if RECONCILIATION.is_file() else {}
        _write(RECONCILIATION, {**prior_reconciliation, **evidence, "dashboard_login": post["current_user"]})
        print(json.dumps({"status": report["status"], "rows": evidence["full_source_to_view_comparison"]["matched_rows"], "writes_performed": False}, ensure_ascii=False))
        return 0 if report["status"] == "READ_ONLY_RECONCILIATION_PASSED" else 1
    pre = _database_snapshot("DATABASE_INGESTION_URL")
    read_cfg = conninfo_to_dict(__import__("os").environ.get("DATABASE_READONLY_URL", ""))
    admin_cfg = conninfo_to_dict(__import__("os").environ.get("DATABASE_ADMIN_URL", ""))
    if (read_cfg.get("host"), read_cfg.get("port"), read_cfg.get("dbname")) != (admin_cfg.get("host"), admin_cfg.get("port"), admin_cfg.get("dbname")):
        raise RuntimeError("Credential aplikasi mengarah ke target database berbeda")
    if pre["server_version_num"] < 150000 or pre["current_user"] != "maven_ingestion_login":
        raise RuntimeError("Versi PostgreSQL atau identitas ingestion tidak sesuai")
    if not pre["schema_validation"]["passed"]:
        raise RuntimeError("Runtime schema/catalog contract check failed; initial load stopped")
    # Conservative capacity guard: current DB + 5x source bytes must remain below quota.
    projected = pre["database_size_bytes"] + SOURCE.stat().st_size * 5
    if projected >= 500_000_000:
        raise RuntimeError("Estimasi konservatif initial load mencapai batas database-size Free Plan")
    report["preflight"] = {"database": pre, "credential_file_ignored": True,
                           "ssl_verify_full": all(conninfo_to_dict(__import__("os").environ[k]).get("sslmode") == "verify-full" for k in ("DATABASE_INGESTION_URL", "DATABASE_READONLY_URL")),
                           "ca_file_present": True, "estimated_database_bytes_upper_bound": projected,
                           "free_plan_database_size_quota_bytes": 500_000_000,
                           "environment_ignored": subprocess.run(["git", "check-ignore", "--quiet", "database/.env.local"], cwd=ROOT).returncode == 0,
                           "environment_tracked": subprocess.run(["git", "ls-files", "--error-unmatch", "database/.env.local"], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0}
    target_empty = pre["relation_counts"] == {name: 0 for name in pre["relation_counts"]}
    if args.load:
        try:
            evidence, load_timings = load_atomically(source, extracted["source_rows"])
        except (psycopg.OperationalError, psycopg.InterfaceError):
            # Never retry blindly after a connection loss near transaction commit.
            readonly_state = _database_snapshot("DATABASE_READONLY_URL")
            expected_counts = {"dim_products": stats["products"], "dim_stores": stats["stores"], "dim_date": stats["dates"], "dim_time": stats["times"], "fact_transactions": stats["rows"], "v_transactions_enriched": stats["rows"]}
            with connection("DATABASE_READONLY_URL") as check_conn:
                with check_conn.cursor() as check_cursor:
                    observed_counts = counts(check_cursor)
                    if observed_counts == {name: 0 for name in observed_counts}:
                        report["status"] = "COMMIT_OUTCOME_UNCERTAIN_TARGET_EMPTY_RETRY_SAFE"
                        report["uncertain_commit_resolution"] = {"counts": observed_counts, "automatic_retry": False, "next_action": "Operator may rerun explicit initial load after reviewing this read-only state."}
                    else:
                        recovery = reconcile(check_cursor, extracted["source_rows"], expected_counts)
                        if recovery["passed"]:
                            evidence = {**recovery, "load_result": "COMMIT_OUTCOME_CONFIRMED", "writes_performed": True}
                            load_timings = {"commit_outcome_reconciliation": 0.0}
                            report["uncertain_commit_resolution"] = {"counts": observed_counts, "complete_match": True, "automatic_retry": False}
                        else:
                            report["status"] = "COMMIT_OUTCOME_UNCERTAIN_PARTIAL_OR_CONFLICTING"
                            report["uncertain_commit_resolution"] = {"counts": observed_counts, "complete_match": False, "automatic_retry": False, "partial_or_conflicting_target": True}
            if report.get("status") in {"COMMIT_OUTCOME_UNCERTAIN_TARGET_EMPTY_RETRY_SAFE", "COMMIT_OUTCOME_UNCERTAIN_PARTIAL_OR_CONFLICTING"}:
                report["read_only_snapshot_after_connection_loss"] = readonly_state
                report["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
                _write(REPORT, report)
                raise RuntimeError(report["status"])
        report["precommit"] = evidence
        report["timings_seconds"] = {**stats.get("timings_seconds", {}), **load_timings,
                                      "extract_validation": stats["extract_validation_seconds"]}
        # Independent read-only login validates committed and populated data.
        post_validation_started = time.perf_counter()
        post = _database_snapshot("DATABASE_READONLY_URL")
        with connection("DATABASE_READONLY_URL") as conn:
            with conn.cursor() as cur:
                post_reconciliation = reconcile(cur, extracted["source_rows"], pre["relation_counts"] | {
                    "dim_products": stats["products"], "dim_stores": stats["stores"], "dim_date": stats["dates"],
                    "dim_time": stats["times"], "fact_transactions": stats["rows"], "v_transactions_enriched": stats["rows"]})
                cur.execute("SELECT count(DISTINCT transaction_id), sum(transaction_qty), sum(revenue), min(transaction_date), max(transaction_date) FROM analytics.v_transactions_enriched")
                kpi = cur.fetchone()
                cur.execute("SELECT year_month, count(DISTINCT transaction_id), sum(transaction_qty), sum(revenue) FROM analytics.v_transactions_enriched GROUP BY year_month ORDER BY year_month")
                monthly = cur.fetchall()
                cur.execute("SELECT store_location, count(DISTINCT transaction_id), sum(transaction_qty), sum(revenue) FROM analytics.v_transactions_enriched GROUP BY store_location ORDER BY store_location")
                stores = cur.fetchall()
        if not post_reconciliation["passed"] or kpi[0] != stats["rows"] or kpi[1] != stats["quantity"] or f"{kpi[2]:.2f}" != stats["revenue"]:
            report["status"] = "POST_COMMIT_VALIDATION_FAILED"
            report["post_commit"] = post_reconciliation
            report["post_commit_database"] = post
            _write(REPORT, report); _write(RECONCILIATION, post_reconciliation)
            raise RuntimeError("Post-commit dashboard validation gagal; data tidak dihapus otomatis")
        report["post_commit"] = post_reconciliation
        report["post_commit_database"] = post
        report["timings_seconds"]["post_commit_validation"] = round(time.perf_counter() - post_validation_started, 3)
        report["status"] = "ALREADY_LOADED" if evidence["load_result"] == "ALREADY_LOADED" else "LOADED_AND_RECONCILED"
        report["kpi_reconciliation"] = _kpi_reconciliation()
        if report["kpi_reconciliation"]["failed"]:
            report["status"] = "KPI_RECONCILIATION_FAILED"
        report["timings_seconds"]["total_pipeline"] = round(time.perf_counter() - total_started, 3)
        if prior_report and report["status"] == "ALREADY_LOADED":
            original = prior_report.get("initial_load_evidence", prior_report)
            report["initial_load_evidence"] = {"status": original.get("status", "LOADED_AND_RECONCILED"),
                "timings_seconds": original.get("timings_seconds"), "precommit": original.get("precommit"),
                "preflight": original.get("preflight"), "post_commit_database": original.get("post_commit_database"),
                "commit_duration_separately_measured": original.get("commit_duration_separately_measured", False)}
            report["repeat_invocation"] = {"result": "ALREADY_LOADED", "writes_performed": False, "full_equivalence_passed": evidence["passed"]}
        _write(RECONCILIATION, {**post_reconciliation, "monthly": [{"year_month": r[0], "transactions": r[1], "units": r[2], "revenue_usd": f"{r[3]:.2f}"} for r in monthly], "stores": [{"store_location": r[0], "transactions": r[1], "units": r[2], "revenue_usd": f"{r[3]:.2f}"} for r in stores], "dashboard_login": post["current_user"]})
        initial_evidence = prior_report.get("initial_load_evidence", prior_report) if prior_report else {}
        initial_pre = initial_evidence.get("preflight", {}).get("database", {})
        initial_post = initial_evidence.get("post_commit_database", {})
        before_size = initial_pre.get("database_size_bytes", pre["database_size_bytes"])
        after_size = initial_post.get("database_size_bytes", post["database_size_bytes"])
        sizes_before = initial_pre.get("relation_sizes", pre["relation_sizes"])
        sizes_after = initial_post.get("relation_sizes", post["relation_sizes"])
        _write(STORAGE, {"database_size_before_bytes": before_size, "database_size_after_bytes": after_size,
                         "relation_sizes_before": sizes_before, "relation_sizes_after": sizes_after,
                         "database_size_delta_bytes": after_size - before_size,
                         "repeat_run_database_size_bytes": post["database_size_bytes"],
                         "free_plan_database_size_quota_bytes": 500_000_000,
                         "note": "PostgreSQL database size is measured directly; platform disk/WAL use is not exposed by these SQL queries."})
    elif target_empty:
        report["status"] = "DRY_RUN_VALIDATED_TARGET_EMPTY"
        report["dry_run"] = {"would_load": stats["rows"], "dimensions": {"dim_products": stats["products"], "dim_stores": stats["stores"], "dim_date": stats["dates"], "dim_time": stats["times"]}, "writes_performed": False}
    else:
        # A populated target is a no-op only if it is a complete typed match.
        with connection("DATABASE_INGESTION_URL") as conn:
            with conn.cursor() as cur:
                expected_counts = {"dim_products": stats["products"], "dim_stores": stats["stores"], "dim_date": stats["dates"], "dim_time": stats["times"], "fact_transactions": stats["rows"], "v_transactions_enriched": stats["rows"]}
                existing = reconcile(cur, extracted["source_rows"], expected_counts)
        if not existing["passed"]:
            raise RuntimeError("Target terisi parsial/konflik; dry-run berhenti tanpa perubahan")
        report["status"] = "ALREADY_LOADED"
        report["dry_run"] = {"writes_performed": False, "equivalence": existing}
    hashes_after = _lineage_hashes()
    if hashes_after != hashes_before:
        raise RuntimeError("Salah satu file dataset berubah selama ETL")
    report["source_hashes_before"] = hashes_before
    report["source_hashes_after"] = hashes_after
    report["checks"] = [
        {"check_id": "ETL-SOURCE-001", "status": "PASS", "detail": "DATA-05 hash lineage and full source validation passed."},
        {"check_id": "ETL-SCHEMA-001", "status": "PASS", "detail": "22 source fields; expected semantic types/features validated."},
        {"check_id": "ETL-LOAD-001", "status": "PASS" if report.get("precommit", report.get("dry_run", {})).get("passed", report.get("status") in {"LOADED_AND_RECONCILED", "ALREADY_LOADED"}) else "FAIL", "detail": "Initial load or complete matching no-op verified."},
        {"check_id": "ETL-RECON-001", "status": "PASS" if report.get("post_commit", {}).get("passed", report.get("dry_run", {}).get("writes_performed") is False) else "FAIL", "detail": "Dashboard session reconciled complete enriched view."},
        {"check_id": "ETL-KPI-001", "status": "PASS" if report.get("kpi_reconciliation", {}).get("failed", 0) == 0 else "FAIL", "detail": "KPI checks match DATA-05 baseline."},
        {"check_id": "ETL-REPEAT-001", "status": "PASS" if report.get("repeat_invocation", {}).get("result") == "ALREADY_LOADED" and not report["repeat_invocation"]["writes_performed"] else "NOT_RUN", "detail": "Repeat invocation returned a full-equivalence no-op."},
        {"check_id": "ETL-HASH-001", "status": "PASS" if hashes_before == hashes_after == LINEAGE_EXPECTED else "FAIL", "detail": "All DATA-05 source files remain byte-identical."},
        {"check_id": "ETL-SEC-001", "status": "PASS" if report.get("preflight", {}).get("environment_ignored") and not report.get("preflight", {}).get("environment_tracked") and report.get("preflight", {}).get("ssl_verify_full") else "FAIL", "detail": "Credential file is ignored/untracked; verified TLS required."},
    ]
    report["summary"] = {status: sum(check["status"] == status for check in report["checks"]) for status in ("PASS", "FAIL", "WARNING", "NOT_RUN")}
    report["summary"]["total_checks"] = len(report["checks"])
    report["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
    _write(REPORT, report)
    print(json.dumps({"status": report["status"], "rows": stats["rows"], "source_sha256": stats["sha256"],
                      "writes_performed": bool(report.get("precommit", {}).get("writes_performed", False))}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
