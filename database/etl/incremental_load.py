"""Explicit, dry-run-by-default incremental CSV ingestion for analytics."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from datetime import date, datetime, time as clock_time, timezone
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict

from .batch_validation import BatchConflictError, BatchValidationError, ValidatedBatch, file_sha256, validate_batch
from .config import CA_FILE, ENV_FILE, ROOT, connection
from .conflict_detection import _db_row_tuple, database_snapshot, plan_batch
from .incremental_ops import apply_batch, classify_uncertain_commit

REPORT = ROOT / "outputs/statistics/incremental_load_validation.json"
LINEAGE = {
    "raw_workbook": (ROOT / "data/raw/coffee_shop_sales.xlsx", "287d06d19f7a832d48f1deea7b149836fb32d591010f060bdcf8d1959653bfe1"),
    "cleaned_intermediate": (ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv", "152a27a32035680a26a5327f5d1d3fad9552fd32b98a89a816bec08b8c093eb4"),
    "enriched_intermediate": (ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv", "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938"),
    "final_dataset": (ROOT / "data/processed/coffee_shop_sales_cleaned.csv", "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938"),
}
LOCK_KEY = 716724091


def _hashes() -> dict[str, str]:
    result = {}
    for name, (path, _) in LINEAGE.items():
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        result[name] = digest.hexdigest()
    return result


def _write_report(report: dict) -> None:
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    temp_path = REPORT.with_suffix(".json.tmp")
    temp_path.write_text(json.dumps(_json_safe(report), ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temp_path.replace(REPORT)


def _json_safe(value):
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, (date, datetime, clock_time)):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return value


def _verify_environment() -> dict:
    if not ENV_FILE.is_file() or not CA_FILE.is_file() or CA_FILE.stat().st_size == 0:
        raise RuntimeError("Project environment or CA certificate is unavailable.")
    import dotenv
    dotenv.load_dotenv(ENV_FILE, override=False)
    variable_names = ("DATABASE_ADMIN_URL", "DATABASE_INGESTION_URL", "DATABASE_READONLY_URL")
    options = {name: conninfo_to_dict(os.getenv(name, "")) for name in variable_names}
    if any(not os.getenv(name) for name in variable_names):
        raise RuntimeError("One or more approved database connections are not configured.")
    if any(options[name].get("sslmode") not in (None, "verify-full") for name in variable_names):
        raise RuntimeError("Every database connection must use sslmode=verify-full; weaker values are rejected.")
    endpoints = {(v.get("host"), v.get("port"), v.get("dbname")) for v in options.values()}
    if len(endpoints) != 1:
        raise RuntimeError("Configured database connections target different PostgreSQL endpoints.")
    ignored = subprocess.run(["git", "check-ignore", "--quiet", "database/.env.local"], cwd=ROOT).returncode == 0
    tracked = subprocess.run(["git", "ls-files", "--error-unmatch", "database/.env.local"], cwd=ROOT,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if not ignored or tracked:
        raise RuntimeError("database/.env.local must be ignored by Git and untracked.")
    return {"sslmode": "verify-full forced by verified client configuration", "ca_certificate_present": True, "credential_file_ignored": ignored,
            "credential_file_tracked": tracked, "endpoint_match_across_roles": True,
            "credential_values_recorded": False}


def _preflight() -> dict:
    environment = _verify_environment()
    before_hashes = _hashes()
    expected = {name: expected_hash for name, (_, expected_hash) in LINEAGE.items()}
    if before_hashes != expected:
        raise RuntimeError("DATA-05 source hash mismatch; no database changes attempted.")
    with connection("DATABASE_ADMIN_URL") as admin, connection("DATABASE_INGESTION_URL") as ingestion, connection("DATABASE_READONLY_URL") as dashboard:
        with admin.cursor() as cur:
            cur.execute("SELECT has_schema_privilege('maven_ingestion_login','analytics','USAGE'),has_schema_privilege('maven_ingestion_login','analytics','CREATE'),has_table_privilege('maven_ingestion_login','analytics.dim_products','INSERT'),has_table_privilege('maven_ingestion_login','analytics.fact_transactions','UPDATE'),has_table_privilege('maven_ingestion_login','analytics.fact_transactions','DELETE'),has_table_privilege('maven_dashboard_login','analytics.fact_transactions','SELECT'),has_table_privilege('maven_dashboard_login','analytics.fact_transactions','INSERT'),has_table_privilege('maven_dashboard_login','analytics.fact_transactions','UPDATE'),has_table_privilege('maven_dashboard_login','analytics.fact_transactions','DELETE')")
            privilege_row = cur.fetchone()
        privilege_check = {
            "ingestion_schema_usage": privilege_row[0], "ingestion_schema_create": privilege_row[1],
            "ingestion_dimension_insert": privilege_row[2], "ingestion_update": privilege_row[3],
            "ingestion_delete": privilege_row[4], "dashboard_select": privilege_row[5],
            "dashboard_insert": privilege_row[6], "dashboard_update": privilege_row[7], "dashboard_delete": privilege_row[8],
        }
        if privilege_row != (True, False, True, False, False, True, False, False, False):
            raise RuntimeError("Effective database privilege contract did not pass.")
        snapshots = {}
        for variable, conn in (("admin", admin), ("ingestion", ingestion), ("dashboard", dashboard)):
            with conn.cursor() as cur:
                cur.execute("SELECT current_database(),current_user,session_user,current_setting('server_version'),current_setting('server_version_num')::int,ssl,version FROM (SELECT pg_backend_pid() AS pid) p LEFT JOIN pg_stat_ssl s ON s.pid=p.pid")
                identity = cur.fetchone()
                state = database_snapshot(cur)
                cur.execute("SELECT (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())")
                tls = cur.fetchone()[0]
            snapshots[variable] = {
                "database": identity[0], "current_user": identity[1], "session_user": identity[2],
                "postgresql_version": identity[3], "server_version_num": identity[4],
                "backend_ssl": bool(tls), "state": state,
            }
        if any(item["server_version_num"] < 150000 for item in snapshots.values()):
            raise RuntimeError("PostgreSQL 15 or newer is required.")
        if snapshots["admin"]["current_user"] != "postgres" or snapshots["ingestion"]["current_user"] != "maven_ingestion_login" or snapshots["dashboard"]["current_user"] != "maven_dashboard_login":
            raise RuntimeError("Independent application sessions did not authenticate as the expected logins.")
        if any(not item["backend_ssl"] for item in snapshots.values()):
            raise RuntimeError("A PostgreSQL session did not report encrypted backend TLS.")
        if not snapshots["ingestion"]["state"]["schema_validation"]["passed"]:
            raise RuntimeError("Deployed analytics schema contract failed the read-only catalog check.")
    return {"environment": environment, "source_hashes": before_hashes,
            "database_sessions": snapshots, "effective_privileges": privilege_check}


def _reconcile_batch(batch: ValidatedBatch, before: dict, expected_after: dict, *, expected_new_records: dict[int, tuple]) -> dict:
    started = time.perf_counter()
    with connection("DATABASE_READONLY_URL") as dashboard:
        with dashboard.cursor() as cur:
            snapshot = database_snapshot(cur)
            ids = sorted(batch.records)
            if ids:
                cur.execute("SELECT * FROM analytics.v_transactions_enriched WHERE transaction_id = ANY(%s) ORDER BY transaction_id", (ids,))
                actual = {int(row[0]): _db_row_tuple(row) for row in cur.fetchall()}
            else:
                actual = {}
            cur.execute("SELECT count(*) FROM analytics.fact_transactions f LEFT JOIN analytics.dim_products p USING(product_id) LEFT JOIN analytics.dim_stores s USING(store_id) LEFT JOIN analytics.dim_date d ON d.calendar_date=f.transaction_date LEFT JOIN analytics.dim_time t USING(transaction_time) WHERE p.product_id IS NULL OR s.store_id IS NULL OR d.calendar_date IS NULL OR t.transaction_time IS NULL")
            orphan_count = cur.fetchone()[0]
            cur.execute("SELECT min(calendar_date),max(calendar_date),count(*) FROM analytics.dim_date")
            dmin, dmax, dcount = cur.fetchone()
    rows_match = actual == batch.records
    counts_match = snapshot["counts"] == expected_after
    continuous = (dmax - dmin).days + 1 == dcount if dmin else dcount == 0
    expected_delta_qty = sum(int(record[3]) for record in expected_new_records.values())
    expected_delta_revenue = sum((record[11] for record in expected_new_records.values()), start=__import__("decimal").Decimal("0.00"))
    delta_qty = snapshot["quantity"] - before["quantity"]
    delta_revenue = snapshot["revenue"] - before["revenue"]
    passed = rows_match and counts_match and orphan_count == 0 and continuous and delta_qty == expected_delta_qty and delta_revenue == expected_delta_revenue
    return {
        "counts": snapshot["counts"], "counts_match": counts_match,
        "database_size_bytes": snapshot["database_size_bytes"],
        "relation_sizes_bytes": snapshot["relation_sizes_bytes"],
        "quantity_before": before["quantity"], "quantity_after": snapshot["quantity"], "quantity_delta": delta_qty,
        "expected_quantity_delta": expected_delta_qty,
        "revenue_before": f"{before['revenue']:.2f}", "revenue_after": f"{snapshot['revenue']:.2f}",
        "revenue_delta": f"{delta_revenue:.2f}", "expected_revenue_delta": f"{expected_delta_revenue:.2f}",
        "matched_batch_transaction_ids": len(actual), "expected_batch_transaction_ids": len(batch.records),
        "canonical_rows_match": rows_match, "orphan_fact_count": orphan_count,
        "continuous_date_dimension": continuous, "passed": passed,
        "dashboard_login": "maven_dashboard_login", "duration_seconds": round(time.perf_counter() - started, 6),
    }


def _summary(report: dict) -> None:
    statuses = [check["status"] for check in report.get("checks", [])]
    report["summary"] = {name: statuses.count(name) for name in ("PASS", "FAIL", "WARNING", "NOT_RUN")}
    report["summary"]["total_checks"] = len(statuses)


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Path to an approved 11- or 22-column transaction CSV.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Validate and plan only (default).")
    mode.add_argument("--execute", action="store_true", help="Apply an explicit atomic ingestion transaction.")
    args = parser.parse_args(argv)
    started = time.perf_counter()
    hashes_before = None
    report: dict = {"task": "ETL-02", "mode": "execute" if args.execute else "dry_run", "status": "IN_PROGRESS",
                    "started_at_utc": datetime.now(timezone.utc).isoformat(), "checks": [], "credential_values_recorded": False}
    try:
        preflight = _preflight()
        hashes_before = preflight["source_hashes"]
        report["preflight"] = preflight
        batch_path = Path(args.input).expanduser()
        if not batch_path.is_absolute():
            batch_path = Path.cwd() / batch_path
        report["batch_input"] = {"filename": batch_path.name, "sha256": file_sha256(batch_path.resolve())}
        batch = validate_batch(batch_path)
        report["batch"] = {
            "filename": batch.path.name, "sha256": batch.sha256, "input_format": batch.input_format,
            "raw_rows": batch.raw_row_count, "within_batch_duplicate_excess_rows": batch.within_batch_duplicate_excess,
            "unique_transaction_ids": len(batch.records), "diagnostics": batch.diagnostics,
        }
        report["timings_seconds"] = dict(batch.timings)
        report["timings_seconds"]["duplicate_detection_local"] = batch.duplicate_detection_seconds
        if not args.execute:
            with connection("DATABASE_READONLY_URL") as dashboard:
                with dashboard.cursor() as cur:
                    lock_state = database_snapshot(cur)
                    plan = plan_batch(cur, batch)
            report["plan"] = {
                "source_rows": plan["source_rows"], "within_batch_duplicate_excess_rows": plan["within_batch_duplicate_excess_rows"],
                "unique_candidate_ids": plan["unique_candidate_ids"], "existing_exact_duplicates": plan["existing_exact_duplicates"],
                "new_transactions": plan["new_transactions"], "new_dimensions": {
                    "products": len(plan["product_rows"]), "stores": len(plan["store_rows"]),
                    "calendar_dates": len(plan["date_rows"]), "times": len(plan["time_rows"])},
                "quantity_if_inserted": plan["candidate_quantity"], "revenue_if_inserted": f"{plan['candidate_revenue']:.2f}",
                "row_accounting_reconciles": plan["source_rows"] == plan["within_batch_duplicate_excess_rows"] + plan["existing_exact_duplicates"] + plan["new_transactions"],
                "database_state_read_only": lock_state,
            }
            report["status"] = "DRY_RUN_PASSED"
            report["checks"] = [
                {"check_id": "ETL02-SOURCE-001", "status": "PASS", "detail": "CSV batch hash and source schema accepted."},
                {"check_id": "ETL02-DATA-001", "status": "PASS", "detail": "Canonical validation and feature recomputation passed."},
                {"check_id": "ETL02-PLAN-001", "status": "PASS" if report["plan"]["row_accounting_reconciles"] else "FAIL", "detail": "Duplicate/new row categories reconcile."},
                {"check_id": "ETL02-WRITE-001", "status": "PASS", "detail": "Dry-run used dashboard SELECT-only session; no writes were performed."},
            ]
        else:
            commit_started = None
            before_state = None
            prepared_plan = None
            try:
                with connection("DATABASE_INGESTION_URL") as ingestion:
                    ingestion.autocommit = True
                    with ingestion.transaction():
                        cur = ingestion.cursor()
                        cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
                        prepared_plan = plan_batch(cur, batch)  # All ID/mapping conflicts are rechecked under the lock.
                        before_state = prepared_plan["before"]
                        evidence, phase_timings = apply_batch(cur, batch, prepared_plan=prepared_plan)
                        commit_started = time.perf_counter()
                    report["timings_seconds"].update(phase_timings)
                    report["timings_seconds"]["commit"] = round(time.perf_counter() - commit_started, 6) if commit_started else 0.0
            except (psycopg.OperationalError, psycopg.InterfaceError):
                # Resolve an uncertain commit through a fresh verified dashboard connection; never retry here.
                expected_new = prepared_plan["new_records"] if prepared_plan else {}
                try:
                    with connection("DATABASE_READONLY_URL") as dashboard:
                        with dashboard.cursor() as cur:
                            ids = sorted(expected_new)
                            if ids:
                                cur.execute("SELECT * FROM analytics.v_transactions_enriched WHERE transaction_id = ANY(%s) ORDER BY transaction_id", (ids,))
                                observed = {int(row[0]): _db_row_tuple(row) for row in cur.fetchall()}
                            else:
                                observed = {}
                    result = classify_uncertain_commit(expected_new, observed)
                except Exception:
                    result = "COMMIT_OUTCOME_UNKNOWN"
                    observed = {}
                report["uncertain_commit_resolution"] = {"result": result, "automatic_retry": False,
                                                          "expected_new_ids": len(expected_new), "observed_new_ids": len(observed),
                                                          "basis": "Fresh DATABASE_READONLY_URL canonical row comparison; no secrets or exception text recorded."}
                report["status"] = result
                if result not in {"COMMIT_CONFIRMED", "NO_NEW_RECORDS"}:
                    report["checks"] = [{"check_id": "ETL02-COMMIT-001", "status": "WARNING", "detail": "Commit outcome requires retry review or manual investigation; no automatic retry was attempted."}]
                    raise RuntimeError("Commit outcome was not confirmed; inspect the sanitized report before any retry.")
                evidence = {"passed": True, "new_transactions": len(expected_new), "fact_rows_inserted": len(expected_new),
                            "counts_after": None, "counts_before": None, "committed_state_confirmed": result}
                phase_timings = {}
            if prepared_plan is None or before_state is None:
                raise RuntimeError("Execution did not produce a transaction plan.")
            post_started = time.perf_counter()
            expected_counts = {
                "dim_products": before_state["counts"]["dim_products"] + len(prepared_plan["product_rows"]),
                "dim_stores": before_state["counts"]["dim_stores"] + len(prepared_plan["store_rows"]),
                "dim_date": before_state["counts"]["dim_date"] + len(prepared_plan["date_rows"]),
                "dim_time": before_state["counts"]["dim_time"] + len(prepared_plan["time_rows"]),
                "fact_transactions": before_state["counts"]["fact_transactions"] + len(prepared_plan["new_ids"]),
                "v_transactions_enriched": before_state["counts"]["v_transactions_enriched"] + len(prepared_plan["new_ids"]),
            }
            post = _reconcile_batch(batch, before_state, expected_counts, expected_new_records=prepared_plan["new_records"])
            report["timings_seconds"]["post_commit_reconciliation"] = post["duration_seconds"]
            report["post_commit"] = post
            if not post["passed"]:
                report["status"] = "POST_COMMIT_RECONCILIATION_FAILED"
            else:
                report["status"] = "LOADED" if prepared_plan["new_ids"] else "NO_NEW_RECORDS"
            report["batch_result"] = {
                "source_rows": batch.raw_row_count,
                "within_batch_exact_duplicate_excess": batch.within_batch_duplicate_excess,
                "unique_candidate_ids": len(batch.records),
                "existing_exact_duplicates": len(prepared_plan["existing_exact_ids"]),
                "new_transactions": len(prepared_plan["new_ids"]), "conflicts": 0, "invalid_rows": 0,
                "inserted_dimensions": {"products": len(prepared_plan["product_rows"]), "stores": len(prepared_plan["store_rows"]),
                                         "calendar_dates": len(prepared_plan["date_rows"]), "times": len(prepared_plan["time_rows"])},
                "fact_rows_inserted": len(prepared_plan["new_ids"]),
                "mutually_exclusive_row_accounting": batch.raw_row_count == (batch.within_batch_duplicate_excess + len(prepared_plan["existing_exact_ids"]) + len(prepared_plan["new_ids"])),
            }
            report["timings_seconds"]["total"] = round(time.perf_counter() - started, 6)
            report["timings_seconds"]["duplicate_detection"] = phase_timings.get("duplicate_and_conflict_detection", batch.duplicate_detection_seconds)
            report["checks"] = [
                {"check_id": "ETL02-ATOMIC-001", "status": "PASS" if evidence.get("passed", True) else "FAIL", "detail": "Whole-batch transaction pre-commit reconciliation."},
                {"check_id": "ETL02-POST-001", "status": "PASS" if post["passed"] else "FAIL", "detail": "Dashboard login verified committed batch canonical rows and deltas."},
                {"check_id": "ETL02-ACCOUNTING-001", "status": "PASS" if report["batch_result"]["mutually_exclusive_row_accounting"] else "FAIL", "detail": "Batch row categories reconcile."},
            ]
        hashes_after = _hashes()
        report["source_hashes_before"] = hashes_before
        report["source_hashes_after"] = hashes_after
        if hashes_after != hashes_before:
            report["checks"].append({"check_id": "ETL02-SOURCE-HASH-002", "status": "FAIL", "detail": "A DATA-05 source file changed during processing."})
            report["status"] = "SOURCE_HASH_CHANGED"
        else:
            report["checks"].append({"check_id": "ETL02-SOURCE-HASH-002", "status": "PASS", "detail": "All DATA-05 source hashes remain unchanged."})
    except BatchConflictError as error:
        report["status"] = "REJECTED_CONFLICT"
        report["rejection"] = {"code": error.code, "rejected_rows": error.rejected_rows, "issues": error.issues}
        report["checks"].append({"check_id": "ETL02-CONFLICT-001", "status": "PASS", "detail": "Conflict detected and no database write was started or transaction rolled back."})
    except BatchValidationError as error:
        report["status"] = "REJECTED_INVALID_DATA"
        report["rejection"] = {"code": error.code, "rejected_rows": error.rejected_rows, "issues": error.issues}
        report["checks"].append({"check_id": "ETL02-VALIDATION-001", "status": "PASS", "detail": "Invalid batch was rejected atomically before persistence."})
    except Exception as error:
        sqlstate = getattr(error, "sqlstate", None)
        report["status"] = report.get("status") if report.get("status") in {"COMMIT_CONFIRMED", "RETRY_SAFE_NOT_COMMITTED", "COMMIT_OUTCOME_UNKNOWN"} else "ROLLED_BACK_OR_PREFLIGHT_FAILED"
        report["failure"] = {"exception_type": type(error).__name__, "sqlstate": sqlstate,
                             "message": "Failure details suppressed; transaction rollback is managed by the PostgreSQL transaction context."}
        report["checks"].append({"check_id": "ETL02-EXEC-001", "status": "FAIL", "detail": "Batch was not reported successful; inspect sanitized failure category and SQLSTATE."})
    report["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
    report.setdefault("timings_seconds", {}).setdefault("total", round(time.perf_counter() - started, 6))
    _summary(report)
    _write_report(report)
    print(json.dumps({"status": report["status"], "batch_sha256": report.get("batch", {}).get("sha256"),
                      "writes_requested": bool(args.execute), "report": "outputs/statistics/incremental_load_validation.json"}, ensure_ascii=False))
    return 0 if report["status"] in {"DRY_RUN_PASSED", "LOADED", "NO_NEW_RECORDS", "COMMIT_CONFIRMED"} else 3


if __name__ == "__main__":
    sys.exit(_main())
