"""Atomic candidate planning, dimension extension, fact loading and reconciliation."""
from __future__ import annotations

import time
from decimal import Decimal

from .batch_validation import ValidatedBatch
from .conflict_detection import _db_row_tuple, database_snapshot, plan_batch


class InjectedBatchFailure(RuntimeError):
    """Test-only failure point used to prove that the surrounding tx rolls back."""


def apply_batch(cursor, batch: ValidatedBatch, *, failpoint: str | None = None, prepared_plan: dict | None = None) -> tuple[dict, dict]:
    """Insert one validated batch. Caller must own one explicit transaction."""
    phase_timings: dict[str, float] = {}
    duplicate_started = time.perf_counter()
    plan = prepared_plan if prepared_plan is not None else plan_batch(cursor, batch)
    phase_timings["duplicate_and_conflict_detection"] = round(time.perf_counter() - duplicate_started, 6)
    dimension_started = time.perf_counter()
    for table, columns, rows in (
        ("dim_products", "product_id,product_category,product_type,product_detail", plan["product_rows"]),
        ("dim_stores", "store_id,store_location", plan["store_rows"]),
        ("dim_date", "calendar_date,year,month,year_month,quarter,week,day_name,day_of_week,is_weekend", plan["date_rows"]),
        ("dim_time", "transaction_time,hour,time_period", plan["time_rows"]),
    ):
        if rows:
            with cursor.copy(f"COPY analytics.{table} ({columns}) FROM STDIN") as copy:
                for row in rows:
                    copy.write_row(row)
    phase_timings["dimension_loading"] = round(time.perf_counter() - dimension_started, 6)
    if failpoint == "after_dimensions":
        raise InjectedBatchFailure("Injected failure after dimension insertion.")

    fact_started = time.perf_counter()
    fact_records = [plan["new_records"][transaction_id] for transaction_id in plan["new_ids"]]
    if fact_records:
        with cursor.copy("COPY analytics.fact_transactions (transaction_id,product_id,store_id,transaction_date,transaction_time,transaction_qty,unit_price) FROM STDIN") as copy:
            for index, record in enumerate(fact_records):
                copy.write_row((record[0], record[6], record[4], record[1], record[2], record[3], record[7]))
                if failpoint == "during_fact_insert" and index == 0:
                    raise InjectedBatchFailure("Injected failure during fact insertion.")
    phase_timings["fact_loading"] = round(time.perf_counter() - fact_started, 6)

    recon_started = time.perf_counter()
    if failpoint == "before_precommit_reconciliation":
        raise InjectedBatchFailure("Injected failure before pre-commit reconciliation.")
    after = database_snapshot(cursor)
    before = plan["before"]
    expected_counts = {
        "dim_products": before["counts"]["dim_products"] + len(plan["product_rows"]),
        "dim_stores": before["counts"]["dim_stores"] + len(plan["store_rows"]),
        "dim_date": before["counts"]["dim_date"] + len(plan["date_rows"]),
        "dim_time": before["counts"]["dim_time"] + len(plan["time_rows"]),
        "fact_transactions": before["counts"]["fact_transactions"] + len(plan["new_ids"]),
        "v_transactions_enriched": before["counts"]["v_transactions_enriched"] + len(plan["new_ids"]),
    }
    count_deltas_pass = after["counts"] == expected_counts
    quantity_delta = after["quantity"] - before["quantity"]
    expected_quantity_delta = plan["candidate_quantity"]
    revenue_delta = after["revenue"] - before["revenue"]
    expected_revenue_delta = plan["candidate_revenue"]
    cursor.execute("SELECT count(*) FROM analytics.fact_transactions f LEFT JOIN analytics.dim_products p USING(product_id) LEFT JOIN analytics.dim_stores s USING(store_id) LEFT JOIN analytics.dim_date d ON d.calendar_date=f.transaction_date LEFT JOIN analytics.dim_time t USING(transaction_time) WHERE p.product_id IS NULL OR s.store_id IS NULL OR d.calendar_date IS NULL OR t.transaction_time IS NULL")
    orphan_count = cursor.fetchone()[0]
    cursor.execute("SELECT count(*) FROM analytics.dim_date")
    date_count = cursor.fetchone()[0]
    cursor.execute("SELECT min(calendar_date),max(calendar_date) FROM analytics.dim_date")
    date_min, date_max = cursor.fetchone()
    calendar_continuous = (date_max - date_min).days + 1 == date_count if date_min is not None else date_count == 0
    if plan["candidate_ids"]:
        cursor.execute("SELECT * FROM analytics.v_transactions_enriched WHERE transaction_id = ANY(%s) ORDER BY transaction_id", (plan["candidate_ids"],))
        matches = {int(row[0]): _db_row_tuple(row) for row in cursor.fetchall()}
    else:
        matches = {}
    candidate_rows_match = matches == batch.records
    accounting_pass = plan["source_rows"] == (plan["within_batch_duplicate_excess_rows"] + plan["existing_exact_duplicates"] + plan["new_transactions"])
    passed = (count_deltas_pass and quantity_delta == expected_quantity_delta and revenue_delta == expected_revenue_delta
              and orphan_count == 0 and calendar_continuous and candidate_rows_match and accounting_pass)
    phase_timings["precommit_reconciliation"] = round(time.perf_counter() - recon_started, 6)
    evidence = {
        "counts_before": before["counts"], "counts_after": after["counts"], "expected_counts_after": expected_counts,
        "database_size_before_bytes": before["database_size_bytes"],
        "database_size_after_before_commit_bytes": after["database_size_bytes"],
        "relation_sizes_after_before_commit_bytes": after["relation_sizes_bytes"],
        "transaction_delta": after["transactions"] - before["transactions"],
        "quantity_before": before["quantity"], "quantity_after": after["quantity"], "quantity_delta": quantity_delta,
        "expected_quantity_delta": expected_quantity_delta,
        "revenue_before": f"{before['revenue']:.2f}", "revenue_after": f"{after['revenue']:.2f}",
        "revenue_delta": f"{revenue_delta:.2f}", "expected_revenue_delta": f"{expected_revenue_delta:.2f}",
        "source_rows": plan["source_rows"], "within_batch_duplicate_excess_rows": plan["within_batch_duplicate_excess_rows"],
        "unique_candidate_ids": plan["unique_candidate_ids"], "existing_exact_duplicates": plan["existing_exact_duplicates"],
        "new_transactions": plan["new_transactions"], "conflicting_rows": 0, "invalid_rows": 0,
        "inserted_dimensions": {"products": len(plan["product_rows"]), "stores": len(plan["store_rows"]),
                                "calendar_dates": len(plan["date_rows"]), "times": len(plan["time_rows"])},
        "fact_rows_inserted": len(plan["new_ids"]), "orphan_fact_count": orphan_count,
        "continuous_date_dimension": calendar_continuous, "all_candidate_rows_match": candidate_rows_match,
        "row_accounting_reconciles": accounting_pass, "passed": passed,
    }
    if not passed:
        raise RuntimeError("Incremental pre-commit reconciliation failed; entire transaction must roll back.")
    return evidence, phase_timings


def classify_uncertain_commit(expected_records: dict[int, tuple], observed_records: dict[int, tuple]) -> str:
    """Resolve an uncertain transaction outcome from fresh persisted canonical rows."""
    if not expected_records:
        return "NO_NEW_RECORDS"
    present = [key for key in expected_records if key in observed_records]
    conflicts = [key for key in present if observed_records[key] != expected_records[key]]
    if conflicts:
        return "COMMIT_OUTCOME_UNKNOWN"
    if len(present) == len(expected_records):
        return "COMMIT_CONFIRMED"
    if not present:
        return "RETRY_SAFE_NOT_COMMITTED"
    return "COMMIT_OUTCOME_UNKNOWN"
