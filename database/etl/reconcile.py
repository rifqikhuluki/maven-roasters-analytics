"""Exact, complete source-to-view reconciliation helpers."""
from __future__ import annotations

from decimal import Decimal


def counts(cursor):
    names = ("dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions", "v_transactions_enriched")
    result = {}
    for name in names:
        cursor.execute(f"SELECT count(*) FROM analytics.{name}")
        result[name] = cursor.fetchone()[0]
    return result


def compare_enriched(cursor, expected_rows):
    cursor.execute("SELECT * FROM analytics.v_transactions_enriched ORDER BY transaction_id")
    count = 0
    for expected in expected_rows:
        actual = cursor.fetchone()
        if actual is None:
            return {"matched_rows": count, "expected_rows": len(expected_rows), "mismatch_count": len(expected_rows) - count,
                    "first_mismatch_transaction_id": expected[0]}
        normalized = list(actual)
        normalized[2] = normalized[2].replace(microsecond=0)
        normalized[7] = Decimal(normalized[7]).quantize(Decimal("0.01"))
        normalized[11] = Decimal(normalized[11]).quantize(Decimal("0.01"))
        comparable = list(expected)
        comparable[7] = Decimal(comparable[7]).quantize(Decimal("0.01"))
        comparable[11] = Decimal(comparable[11]).quantize(Decimal("0.01"))
        comparable[12] = int(comparable[12]); comparable[13] = int(comparable[13])
        comparable[15] = int(comparable[15]); comparable[18] = int(comparable[18])
        comparable[19] = bool(comparable[19]); comparable[20] = int(comparable[20])
        if tuple(normalized) != tuple(comparable):
            return {"matched_rows": count, "expected_rows": len(expected_rows), "mismatch_count": 1,
                    "first_mismatch_transaction_id": expected[0]}
        count += 1
    if cursor.fetchone() is not None:
        return {"matched_rows": count, "expected_rows": len(expected_rows), "mismatch_count": 1,
                "first_mismatch_transaction_id": None}
    return {"matched_rows": count, "expected_rows": len(expected_rows), "mismatch_count": 0,
            "first_mismatch_transaction_id": None}


def reconcile(cursor, expected_rows, expected_counts):
    actual_counts = counts(cursor)
    count_ok = actual_counts == expected_counts
    cursor.execute("SELECT count(DISTINCT transaction_id), sum(transaction_qty), sum(revenue), min(transaction_date), max(transaction_date) FROM analytics.fact_transactions")
    metrics = cursor.fetchone()
    cursor.execute("SELECT count(*) FROM analytics.fact_transactions f LEFT JOIN analytics.dim_products p USING(product_id) LEFT JOIN analytics.dim_stores s USING(store_id) LEFT JOIN analytics.dim_date d ON d.calendar_date=f.transaction_date LEFT JOIN analytics.dim_time t USING(transaction_time) WHERE p.product_id IS NULL OR s.store_id IS NULL OR d.calendar_date IS NULL OR t.transaction_time IS NULL")
    orphans = cursor.fetchone()[0]
    row_comparison = compare_enriched(cursor, expected_rows)
    revenue = Decimal(metrics[2]).quantize(Decimal("0.01"))
    passed = count_ok and metrics[0] == expected_counts["fact_transactions"] and metrics[1] == 214470 and revenue == Decimal("698812.33") and orphans == 0 and row_comparison["mismatch_count"] == 0
    return {"counts": actual_counts, "counts_match": count_ok,
            "distinct_transaction_ids": metrics[0], "total_quantity": metrics[1], "total_revenue": f"{revenue:.2f}",
            "date_min": str(metrics[3]), "date_max": str(metrics[4]), "orphan_facts": orphans,
            "full_source_to_view_comparison": row_comparison, "passed": passed}
