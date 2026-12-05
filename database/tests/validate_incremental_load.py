"""Local, mock and rollback-only validation for ETL-02 incremental loading."""
from __future__ import annotations

import csv
import json
import sys
import tempfile
import time
from datetime import date, time as clock_time
from decimal import Decimal
from pathlib import Path

import psycopg

from analytics.scripts.preprocess import REQUIRED_COLUMNS
from database.etl.batch_validation import (
    BatchConflictError, BatchValidationError, validate_batch,
)
from database.etl.config import ROOT, connection
from database.etl.conflict_detection import database_snapshot, plan_batch
from database.etl.extract import extract_and_validate
from database.etl.incremental_load import LOCK_KEY, _preflight, _hashes
from database.etl.incremental_ops import (
    InjectedBatchFailure, apply_batch, classify_uncertain_commit,
)
from database.etl.reconcile import compare_enriched

RESULTS = ROOT / "outputs/statistics/incremental_test_results.csv"
REGRESSION = ROOT / "outputs/statistics/incremental_regression_report.json"
FIXTURE = ROOT / "database/tests/fixtures/incremental_batch_example.csv"


class ExpectedRollback(Exception):
    pass


def assert_true(condition, message):
    if not condition:
        raise AssertionError(message)


def make_row(transaction_id=990100101, *, product_id=990100101, store_id=990100101,
             transaction_date="2024-02-29", transaction_time="21:00:00",
             quantity="2", price="12.50", location="ETL-02 Test Store",
             category="ETL-02 Test Category", product_type="ETL-02 Test Type",
             detail="ETL-02 Test Product"):
    return {
        "transaction_id": str(transaction_id), "transaction_date": transaction_date,
        "transaction_time": transaction_time, "transaction_qty": str(quantity),
        "store_id": str(store_id), "store_location": location, "product_id": str(product_id),
        "unit_price": str(price), "product_category": category,
        "product_type": product_type, "product_detail": detail,
    }


def write_batch(rows, columns=None):
    handle = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", suffix=".csv", delete=False)
    path = Path(handle.name)
    try:
        writer = csv.DictWriter(handle, fieldnames=columns or list(REQUIRED_COLUMNS))
        writer.writeheader()
        writer.writerows(rows)
    finally:
        handle.close()
    return path


def run():
    results = []
    previous_cli = {}
    try:
        previous_cli = json.loads((ROOT / "outputs/statistics/incremental_load_validation.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        pass
    pre_test_state = previous_cli.get("preflight", {}).get("database_sessions", {}).get("dashboard", {}).get("state", {})

    def check(check_id, category, fn):
        started = time.perf_counter()
        try:
            details = fn()
            results.append({"check_id": check_id, "category": category, "status": "PASS",
                            "duration_seconds": round(time.perf_counter() - started, 6),
                            "details": str(details or "passed")})
        except Exception as exc:  # report type only; no connection strings are included
            results.append({"check_id": check_id, "category": category, "status": "FAIL",
                            "duration_seconds": round(time.perf_counter() - started, 6),
                            "details": f"{type(exc).__name__}: {str(exc)[:240]}"})

    check("LOCAL-VALID-001", "local", lambda: _assert_valid(make_row()))
    check("LOCAL-VALID-002", "local", lambda: _assert_new_dimensions_and_other(make_row(transaction_date="2024-02-29", transaction_time="21:00:00")))
    check("LOCAL-DEDUP-001", "local", lambda: _assert_batch_duplicate())
    check("LOCAL-CONFLICT-001", "local", lambda: _assert_batch_conflict())
    check("LOCAL-DIM-CONFLICT-001", "local", lambda: _assert_batch_dimension_conflicts())
    check("LOCAL-DISTINCT-001", "local", lambda: _assert_distinct_ids_same_content())
    check("LOCAL-DERIVED-001", "local", lambda: _assert_enriched_and_tampered_derived())
    check("LOCAL-INVALID-001", "local", lambda: _assert_invalid_input_matrix())
    check("LOCAL-SCHEMA-001", "local", lambda: _assert_unsupported_schema())
    check("LOCAL-HASH-001", "local", lambda: _assert_source_hash_recorded())
    check("MOCK-COMMIT-001", "mock", lambda: _assert_uncertain_commit_scenarios())
    check("LIVE-PREFLIGHT-001", "live_read_only", _assert_live_preflight)
    check("LIVE-BASELINE-001", "live_read_only", _assert_full_baseline_reconciliation)
    check("LIVE-ROLLBACK-001", "live_rollback_only", _assert_success_and_idempotency_rollback)
    check("LIVE-ROLLBACK-002", "live_rollback_only", _assert_faultpoint_rollbacks)
    check("LIVE-IDEMPOTENCY-001", "live_rollback_only", _assert_existing_exact_duplicate_noop)
    check("LIVE-CONFLICT-001", "live_rollback_only", _assert_existing_conflict_rejections)
    check("LIVE-DIM-CONFLICT-001", "live_rollback_only", _assert_dimension_conflict_rejections)
    check("LIVE-LOCK-001", "live_rollback_only", _assert_cooperating_loader_lock)
    check("LIVE-BASELINE-002", "live_read_only", _assert_baseline_unchanged)

    results.append({"check_id": "LIVE-COMMITTED-BATCH-001", "category": "live_committed", "status": "NOT_RUN",
                    "duration_seconds": 0.0,
                    "details": "No owner-provided real incremental batch; committing synthetic data to the historical Supabase database is prohibited."})
    results.append({"check_id": "ETL01-TIMING-001", "category": "historical_timing", "status": "WARNING",
                    "duration_seconds": 0.0,
                    "details": "ETL-01 did not separately capture every commit/post-commit duration; this historical run is not reconstructed. ETL-02 instruments future real execution phases."})

    final_state = _dashboard_snapshot()
    final_hashes = _hashes()

    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    with RESULTS.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=("check_id", "category", "status", "duration_seconds", "details"))
        writer.writeheader()
        writer.writerows(results)
    counts = {status: sum(row["status"] == status for row in results) for status in ("PASS", "FAIL", "WARNING", "NOT_RUN")}
    report = {
        "task": "ETL-02", "validation_type": "local, mock, read-only live, rollback-only live",
        "checks": results, "summary": {**counts, "total": len(results)},
        "source_hashes_after": final_hashes,
        "final_live_database_state": {"relation_counts": final_state["counts"],
                                       "quantity": final_state["quantity"],
                                       "revenue": f"{final_state['revenue']:.2f}",
                                       "date_min": str(final_state["fact_min_date"]),
                                       "date_max": str(final_state["fact_max_date"]),
                                       "database_size_bytes": final_state["database_size_bytes"],
                                       "relation_sizes_bytes": final_state["relation_sizes_bytes"]},
        "storage_measurement": {"pre_test_database_size_bytes": pre_test_state.get("database_size_bytes"),
                                "post_test_database_size_bytes": final_state["database_size_bytes"],
                                "observed_delta_bytes": (final_state["database_size_bytes"] - pre_test_state["database_size_bytes"]
                                                          if pre_test_state.get("database_size_bytes") is not None else None),
                                "note": "Database/relation size is a PostgreSQL catalog measurement and may move due managed maintenance; rollback confirms no persisted synthetic rows."},
        "live_committed_incremental_batch": {"status": "NOT_RUN", "reason": "No owner-provided business batch was supplied; synthetic persistence to the historical Supabase schema is prohibited."},
        "mock_uncertain_commit": "Mock classification only; not evidence of a live network fault or committed batch.",
        "synthetic_live_records_persisted": False,
    }
    REGRESSION.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"summary": report["summary"], "regression_report": str(REGRESSION.relative_to(ROOT)),
                      "results_csv": str(RESULTS.relative_to(ROOT))}, ensure_ascii=False))
    return 0 if counts["FAIL"] == 0 else 1


def _assert_valid(row):
    path = write_batch([row])
    try:
        batch = validate_batch(path)
        assert_true(len(batch.records) == 1, "expected one canonical record")
        assert_true(batch.records[int(row["transaction_id"])][11] == Decimal("25.00"), "decimal revenue mismatch")
        return "one valid record, exact Decimal revenue"
    finally:
        path.unlink(missing_ok=True)


def _assert_new_dimensions_and_other(row):
    path = write_batch([row])
    try:
        batch = validate_batch(path)
        record = next(iter(batch.records.values()))
        assert_true(record[1] == date(2024, 2, 29) and record[20] == 21 and record[21] == "Other", "leap day or fallback period mismatch")
        assert_true(record[8:11] == ("ETL-02 Test Category", "ETL-02 Test Type", "ETL-02 Test Product"), "new dimension metadata rejected")
        return "2024 leap day, new category/type/store/product and Other accepted"
    finally:
        path.unlink(missing_ok=True)


def _assert_batch_duplicate():
    row = make_row()
    path = write_batch([row, dict(row)])
    try:
        batch = validate_batch(path)
        assert_true(batch.raw_row_count == 2 and batch.within_batch_duplicate_excess == 1 and len(batch.records) == 1, "duplicate row accounting mismatch")
        return "2 source rows = 1 within-batch excess + 1 candidate"
    finally:
        path.unlink(missing_ok=True)


def _assert_batch_conflict():
    path = write_batch([make_row(), make_row(quantity="3")])
    try:
        try:
            validate_batch(path)
        except BatchConflictError as exc:
            assert_true(exc.code == "BATCH_ID_CONFLICT", "wrong conflict code")
            return "same ID with changed canonical quantity rejected"
        raise AssertionError("conflicting same-ID rows were accepted")
    finally:
        path.unlink(missing_ok=True)


def _assert_batch_dimension_conflicts():
    first = make_row(transaction_id=990100110, product_id=990100110, store_id=990100110)
    product_conflict = dict(first, transaction_id="990100111", product_detail="Changed metadata")
    store_conflict = dict(first, transaction_id="990100112", store_location="Changed location")
    for pair in ([first, product_conflict], [first, store_conflict]):
        path = write_batch(pair)
        try:
            try:
                validate_batch(path)
            except BatchValidationError:
                pass
            else:
                raise AssertionError("conflicting new dimension definitions in one batch were accepted")
        finally:
            path.unlink(missing_ok=True)
    return "conflicting product and store definitions within batch rejected before persistence"


def _assert_distinct_ids_same_content():
    first, second = make_row(transaction_id=990100102), make_row(transaction_id=990100103)
    path = write_batch([first, second])
    try:
        batch = validate_batch(path)
        assert_true(len(batch.records) == 2 and batch.within_batch_duplicate_excess == 0, "distinct transactions were deduplicated")
        return "identical business attributes with distinct IDs retained"
    finally:
        path.unlink(missing_ok=True)


def _assert_enriched_and_tampered_derived():
    import pandas as pd
    from analytics.scripts.preprocess import FEATURE_COLUMNS
    row = make_row(transaction_id=990100104)
    source_path = write_batch([row])
    try:
        batch = validate_batch(source_path)
        enriched_row = dict(zip(FEATURE_COLUMNS, next(iter(batch.records.values()))))
        valid_path = write_batch([enriched_row], columns=FEATURE_COLUMNS)
        try:
            assert_true(validate_batch(valid_path).input_format == "enriched_22", "valid enriched schema rejected")
        finally:
            valid_path.unlink(missing_ok=True)
        enriched_row["year"] = "2023"
        invalid_path = write_batch([enriched_row], columns=FEATURE_COLUMNS)
        try:
            try:
                validate_batch(invalid_path)
            except BatchValidationError as exc:
                assert_true(exc.code == "DERIVED_VALUE_MISMATCH", "wrong derived mismatch code")
            else:
                raise AssertionError("tampered derived feature accepted")
        finally:
            invalid_path.unlink(missing_ok=True)
        return "enriched input recomputed; tampered year rejected"
    finally:
        source_path.unlink(missing_ok=True)


def _assert_invalid_input_matrix():
    invalid_rows = [
        make_row(transaction_id="x"), make_row(quantity="0"), make_row(quantity="1.5"),
        make_row(transaction_date="2024-02-30"), make_row(transaction_time="25:00:00"),
        make_row(price="0"), make_row(price="NaN"), make_row(price="1.001"),
        make_row(quantity="2147483648"), make_row(price="100000000.00"),
        make_row(detail="   "), make_row(transaction_date=""),
    ]
    failures = []
    for row in invalid_rows:
        path = write_batch([row])
        try:
            try:
                validate_batch(path)
                failures.append("accepted invalid row")
            except BatchValidationError:
                pass
        finally:
            path.unlink(missing_ok=True)
    assert_true(not failures, "; ".join(failures))
    return f"{len(invalid_rows)} invalid cases rejected as whole batches"


def _assert_unsupported_schema():
    row = make_row()
    row["unexpected"] = "x"
    path = write_batch([row], columns=list(row))
    try:
        try:
            validate_batch(path)
        except BatchValidationError as exc:
            assert_true(exc.code == "UNSUPPORTED_SCHEMA", "wrong schema rejection")
            return "unsupported extra column rejected"
        raise AssertionError("unsupported column accepted")
    finally:
        path.unlink(missing_ok=True)


def _assert_source_hash_recorded():
    path = write_batch([make_row()])
    try:
        batch = validate_batch(path)
        import hashlib
        expected = hashlib.sha256(path.read_bytes()).hexdigest()
        assert_true(batch.sha256 == expected, "batch hash mismatch")
        return "input batch SHA-256 captured before parse"
    finally:
        path.unlink(missing_ok=True)


def _assert_uncertain_commit_scenarios():
    expected = {991: ("canonical-row",)}
    actual = {
        "before_commit_failure": ("", "RETRY_SAFE_NOT_COMMITTED"),
        "commit_applied_ack_lost": ({991: ("canonical-row",)}, "COMMIT_CONFIRMED"),
        "unknown_no_evidence": ({}, "RETRY_SAFE_NOT_COMMITTED"),
        "reconcile_not_committed": ({}, "RETRY_SAFE_NOT_COMMITTED"),
        "reconcile_committed": ({991: ("canonical-row",)}, "COMMIT_CONFIRMED"),
        "partial_or_conflicting": ({991: ("unexpected-row",)}, "COMMIT_OUTCOME_UNKNOWN"),
    }
    for name, (observed, wanted) in actual.items():
        if observed == "":
            observed = {}
        got = classify_uncertain_commit(expected, observed)
        assert_true(got == wanted, f"{name}: got {got}, wanted {wanted}")
    return "6 deterministic mocked persisted-state classifications; no network fault injection"


def _assert_live_preflight():
    result = _preflight()
    assert_true(result["database_sessions"]["ingestion"]["state"]["transactions"] == 149116, "historical count mismatch")
    assert_true(all(s["backend_ssl"] for s in result["database_sessions"].values()), "TLS not verified")
    return "admin/ingestion/dashboard identities, verify-full TLS, schema, privileges, hashes"


def _assert_full_baseline_reconciliation():
    enriched, transformed = extract_and_validate()
    with connection("DATABASE_READONLY_URL") as conn, conn.cursor() as cur:
        result = compare_enriched(cur, transformed["source_rows"])
        snap = database_snapshot(cur)
    assert_true(result["mismatch_count"] == 0 and result["matched_rows"] == 149116, f"full comparison failed: {result}")
    assert_true(snap["quantity"] == 214470 and snap["revenue"] == Decimal("698812.33"), "historical KPI mismatch")
    assert_true(len(enriched) == 149116, "source rows mismatch")
    return "149,116 x 22 exact source-to-view comparison; quantity/revenue baseline matches"


def _batch(path=FIXTURE):
    return validate_batch(path)


def _assert_success_and_idempotency_rollback():
    extra = make_row(transaction_id=990100003, transaction_date="2022-12-31", transaction_time="23:59:59",
                     quantity="1", price="1.00")
    with FIXTURE.open(encoding="utf-8", newline="") as stream:
        fixture_rows = list(csv.DictReader(stream))
    path = write_batch([*fixture_rows, extra, _existing_source_row()])
    batch = validate_batch(path)
    with connection("DATABASE_INGESTION_URL") as conn:
        before = None
        try:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
                    plan = plan_batch(cur, batch)
                    before = plan["before"]
                    evidence, _ = apply_batch(cur, batch, prepared_plan=plan)
                    assert_true(evidence["passed"] and evidence["new_transactions"] == 3
                                and evidence["existing_exact_duplicates"] == 1, "mixed duplicate/new rollback fixture did not reconcile")
                    second = plan_batch(cur, batch)
                    evidence2, _ = apply_batch(cur, batch, prepared_plan=second)
                    assert_true(evidence2["new_transactions"] == 0 and evidence2["existing_exact_duplicates"] == 4, "repeat batch not idempotent")
                    assert_true(second["before"]["counts"] == evidence["counts_after"], "repeat changed dimensions or facts")
                    assert_true(evidence["inserted_dimensions"]["calendar_dates"] >= 245, "calendar did not expand across backfill and future coverage")
                raise ExpectedRollback()
        except ExpectedRollback:
            pass
    path.unlink(missing_ok=True)
    after = _dashboard_snapshot()
    assert_true(before is not None and after["counts"] == before["counts"] and after["quantity"] == before["quantity"] and after["revenue"] == before["revenue"], "rollback left rows behind")
    return "new product/store, future and backfill dates, calendar gaps, new times, 3 facts loaded and replayed, then full transaction rolled back"


def _assert_faultpoint_rollbacks():
    batch = _batch()
    for point in ("after_dimensions", "during_fact_insert", "before_precommit_reconciliation"):
        try:
            with connection("DATABASE_INGESTION_URL") as conn:
                try:
                    with conn.transaction():
                        with conn.cursor() as cur:
                            cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
                            apply_batch(cur, batch, failpoint=point)
                except InjectedBatchFailure:
                    pass
        except Exception as exc:
            raise AssertionError(f"{point} did not roll back safely ({type(exc).__name__})") from None
        snap = _dashboard_snapshot()
        assert_true(snap["counts"]["fact_transactions"] == 149116 and snap["quantity"] == 214470 and snap["revenue"] == Decimal("698812.33"), f"persistent changes after {point}")
    return "three injected failures rolled back; historical counts and totals unchanged"


def _assert_existing_exact_duplicate_noop():
    path = write_batch([_existing_source_row()])
    try:
        batch = validate_batch(path)
        with connection("DATABASE_INGESTION_URL") as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
                    plan = plan_batch(cur, batch)
                    evidence, _ = apply_batch(cur, batch, prepared_plan=plan)
                    assert_true(evidence["new_transactions"] == 0 and evidence["existing_exact_duplicates"] == 1,
                                "existing exact transaction was not skipped")
                    assert_true(evidence["counts_before"] == evidence["counts_after"], "no-op changed relation counts")
        _assert_baseline_unchanged()
        return "existing baseline transaction classified as exact duplicate; no dimension/fact writes"
    finally:
        path.unlink(missing_ok=True)


def _assert_cooperating_loader_lock():
    with connection("DATABASE_INGESTION_URL") as first, connection("DATABASE_INGESTION_URL") as second:
        with first.transaction():
            with first.cursor() as cur:
                cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
            try:
                with second.transaction():
                    with second.cursor() as cur:
                        cur.execute("SET LOCAL lock_timeout = '250ms'")
                        cur.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))
            except psycopg.errors.LockNotAvailable as exc:
                assert_true(exc.sqlstate == "55P03", "wrong lock timeout SQLSTATE")
            else:
                raise AssertionError("second cooperating loader acquired held lock")
    _assert_baseline_unchanged()
    return "second ingestion session timed out on shared transaction lock (55P03); no writes"


def _existing_source_row():
    with connection("DATABASE_READONLY_URL") as conn, conn.cursor() as cur:
        cur.execute("SELECT transaction_id,transaction_date,transaction_time,transaction_qty,store_id,store_location,product_id,unit_price,product_category,product_type,product_detail FROM analytics.v_transactions_enriched ORDER BY transaction_id LIMIT 1")
        names = [column.name for column in cur.description]
        row = cur.fetchone()
    result = dict(zip(names, row))
    for key in ("transaction_id", "transaction_qty", "store_id", "product_id"):
        result[key] = str(result[key])
    result["transaction_date"] = result["transaction_date"].isoformat()
    result["transaction_time"] = result["transaction_time"].isoformat()
    result["unit_price"] = format(result["unit_price"], ".2f")
    return result


def _assert_existing_conflict_rejections():
    base = _existing_source_row()
    cases = [("transaction_qty", str(int(base["transaction_qty"]) + 1)),
             ("unit_price", format(Decimal(base["unit_price"]) + Decimal("0.01"), ".2f")),
             ("transaction_date", "2024-02-29"),
             ("transaction_time", "00:00:00" if base["transaction_time"] != "00:00:00" else "00:00:01")]
    for field, value in cases:
        changed = dict(base); changed[field] = value
        path = write_batch([changed])
        try:
            batch = validate_batch(path)
            with connection("DATABASE_INGESTION_URL") as conn, conn.cursor() as cur:
                try:
                    plan_batch(cur, batch)
                except BatchConflictError as exc:
                    assert_true(exc.code == "EXISTING_TRANSACTION_CONFLICT", f"{field}: incorrect conflict")
                else:
                    raise AssertionError(f"existing ID changed {field} accepted")
        finally:
            path.unlink(missing_ok=True)
    return "existing transaction ID changes to quantity, price, date, and time rejected"


def _assert_dimension_conflict_rejections():
    base = _existing_source_row()
    cases = [("product_detail", "ETL-02 conflicting product metadata"),
             ("store_location", "ETL-02 conflicting store metadata")]
    for field, value in cases:
        changed = dict(base)
        changed["transaction_id"] = str(990100200 if field == "product_detail" else 990100201)
        changed[field] = value
        path = write_batch([changed])
        try:
            batch = validate_batch(path)
            with connection("DATABASE_INGESTION_URL") as conn, conn.cursor() as cur:
                try:
                    plan_batch(cur, batch)
                except BatchConflictError as exc:
                    assert_true(exc.code == "DIMENSION_METADATA_CONFLICT", f"{field}: incorrect conflict")
                else:
                    raise AssertionError(f"new transaction with conflicting {field} accepted")
        finally:
            path.unlink(missing_ok=True)
    return "new IDs referencing existing product/store IDs with changed metadata rejected"


def _dashboard_snapshot():
    with connection("DATABASE_READONLY_URL") as conn, conn.cursor() as cur:
        return database_snapshot(cur)


def _assert_baseline_unchanged():
    snapshot = _dashboard_snapshot()
    expected_counts = {"dim_products": 80, "dim_stores": 3, "dim_date": 181,
                       "dim_time": 25762, "fact_transactions": 149116, "v_transactions_enriched": 149116}
    assert_true(snapshot["counts"] == expected_counts, f"unexpected live counts {snapshot['counts']}")
    assert_true(snapshot["quantity"] == 214470 and snapshot["revenue"] == Decimal("698812.33"), "baseline totals changed")
    return "no synthetic records persisted; all six relations match ETL-01 baseline"


if __name__ == "__main__":
    sys.exit(run())
