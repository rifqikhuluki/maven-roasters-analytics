"""Atomic COPY loading with initial-state coordination and reconciliation."""
from __future__ import annotations

import time

from .reconcile import counts, reconcile
from .transform import rows_from_frame

EMPTY = {name: 0 for name in ("dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions", "v_transactions_enriched")}


def load_atomically(frame, expected_rows):
    """Load only into an empty target; all writes and pre-commit checks are atomic."""
    import psycopg

    timings = {}
    product_rows, store_rows, date_rows, time_rows, fact_rows = rows_from_frame(frame)
    connection = psycopg.Connection
    del connection
    from .config import connection as open_connection
    with open_connection("DATABASE_INGESTION_URL") as conn:
        conn.autocommit = True
        with conn.transaction():
            cursor = conn.cursor()
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", (716724091,))
            current = counts(cursor)
            if current != EMPTY:
                expected_counts = {
                    "dim_products": len(product_rows), "dim_stores": len(store_rows),
                    "dim_date": len(date_rows), "dim_time": len(time_rows),
                    "fact_transactions": len(fact_rows), "v_transactions_enriched": len(fact_rows),
                }
                existing = reconcile(cursor, expected_rows, expected_counts)
                if existing["passed"]:
                    return {**existing, "load_result": "ALREADY_LOADED", "writes_performed": False}, timings
                raise RuntimeError(f"Target berisi data parsial/konflik; tidak ada perubahan; counts={current}")
            for relation, columns, rows in (
                ("dim_products", "product_id, product_category, product_type, product_detail", product_rows),
                ("dim_stores", "store_id, store_location", store_rows),
                ("dim_date", "calendar_date, year, month, year_month, quarter, week, day_name, day_of_week, is_weekend", date_rows),
                ("dim_time", "transaction_time, hour, time_period", time_rows),
                ("fact_transactions", "transaction_id, product_id, store_id, transaction_date, transaction_time, transaction_qty, unit_price", fact_rows),
            ):
                started = time.perf_counter()
                with cursor.copy(f"COPY analytics.{relation} ({columns}) FROM STDIN") as copy:
                    for row in rows:
                        copy.write_row(row)
                timings[relation] = round(time.perf_counter() - started, 3)
            started = time.perf_counter()
            evidence = reconcile(cursor, expected_rows, {
                "dim_products": len(product_rows), "dim_stores": len(store_rows),
                "dim_date": len(date_rows), "dim_time": len(time_rows),
                "fact_transactions": len(fact_rows), "v_transactions_enriched": len(fact_rows),
            })
            timings["precommit_reconciliation"] = round(time.perf_counter() - started, 3)
            if not evidence["passed"]:
                raise RuntimeError("Rekonsiliasi pra-commit gagal; transaksi dibatalkan")
            commit_started = time.perf_counter()
        timings["commit"] = round(time.perf_counter() - commit_started, 6)
        return {**evidence, "load_result": "LOADED", "writes_performed": True}, timings
