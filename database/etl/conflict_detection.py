"""Canonical transaction and dimension conflict detection against PostgreSQL."""
from __future__ import annotations

from datetime import date, time
from decimal import Decimal

from analytics.scripts.preprocess import classify_time_period

from .batch_validation import BatchConflictError, ValidatedBatch
from .reconcile import counts


def _db_row_tuple(row) -> tuple:
    values = list(row)
    values[0] = int(values[0]); values[3] = int(values[3]); values[4] = int(values[4]); values[6] = int(values[6])
    values[2] = values[2].replace(microsecond=0)
    values[7] = Decimal(values[7]).quantize(Decimal("0.01")); values[11] = Decimal(values[11]).quantize(Decimal("0.01"))
    for index in (12, 13, 15, 18, 20):
        values[index] = int(values[index])
    values[19] = bool(values[19])
    return tuple(values)


def _date_row(value: date) -> tuple:
    names = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
    iso = value.isocalendar()
    return (value, value.year, value.month, f"{value.year:04d}-{value.month:02d}",
            (value.month - 1) // 3 + 1, f"{iso.year:04d}-W{iso.week:02d}",
            names[value.weekday()], value.isoweekday(), value.isoweekday() >= 6)


def database_snapshot(cursor) -> dict:
    table_counts = counts(cursor)
    cursor.execute("SELECT count(DISTINCT transaction_id), COALESCE(sum(transaction_qty),0), COALESCE(sum(revenue),0), min(transaction_date), max(transaction_date) FROM analytics.fact_transactions")
    fact = cursor.fetchone()
    cursor.execute("SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname")
    relations = cursor.fetchall()
    cursor.execute("SELECT count(*) FILTER (WHERE table_name <> 'v_transactions_enriched'),count(*) FILTER (WHERE table_name = 'v_transactions_enriched') FROM information_schema.columns WHERE table_schema='analytics'")
    columns = cursor.fetchone()
    cursor.execute("SELECT count(*) FILTER (WHERE contype='p'),count(*) FILTER (WHERE contype='f'),count(*) FILTER (WHERE contype='c' AND convalidated) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='analytics'")
    constraints = cursor.fetchone()
    cursor.execute("SELECT count(*) FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='analytics' AND i.indisvalid AND NOT i.indisprimary")
    indexes = cursor.fetchone()[0]
    cursor.execute("SELECT is_generated,generation_expression,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema='analytics' AND table_name='fact_transactions' AND column_name='revenue'")
    generated = cursor.fetchone()
    cursor.execute("SELECT pg_database_size(current_database())")
    database_size_bytes = cursor.fetchone()[0]
    cursor.execute("""
        SELECT c.relname, pg_relation_size(c.oid), pg_indexes_size(c.oid), pg_total_relation_size(c.oid)
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')
        ORDER BY c.relname
    """)
    relation_sizes = {name: {"table_bytes": table_bytes, "index_bytes": index_bytes, "total_bytes": total_bytes}
                      for name, table_bytes, index_bytes, total_bytes in cursor.fetchall()}
    relation_names = {r[0] for r in relations}
    schema_ok = (relation_names == {"dim_products","dim_stores","dim_date","dim_time","fact_transactions","v_transactions_enriched"}
                 and columns == (26,22) and constraints == (5,4,18) and indexes == 4
                 and generated is not None and generated[0] == "ALWAYS" and generated[2:] == (12,2))
    return {
        "counts": table_counts, "transactions": fact[0], "quantity": int(fact[1]),
        "revenue": Decimal(fact[2]).quantize(Decimal("0.01")),
        "fact_min_date": fact[3], "fact_max_date": fact[4],
        "database_size_bytes": database_size_bytes, "relation_sizes_bytes": relation_sizes,
        "schema_validation": {"passed": schema_ok, "relations": {r[0]: r[1] for r in relations},
                              "base_columns": columns[0], "view_columns": columns[1],
                              "primary_keys": constraints[0], "foreign_keys": constraints[1],
                              "validated_checks": constraints[2], "additional_indexes": indexes,
                              "generated_revenue": None if generated is None else {"expression": generated[1], "precision": generated[2], "scale": generated[3]}},
    }


def plan_batch(cursor, batch: ValidatedBatch) -> dict:
    """Classify exact IDs and dimension additions while the caller holds the load lock."""
    before = database_snapshot(cursor)
    ids = sorted(batch.records)
    existing_records: dict[int, tuple] = {}
    if ids:
        cursor.execute("SELECT * FROM analytics.v_transactions_enriched WHERE transaction_id = ANY(%s) ORDER BY transaction_id", (ids,))
        existing_records = {int(row[0]): _db_row_tuple(row) for row in cursor.fetchall()}
    conflicts = [transaction_id for transaction_id, actual in existing_records.items() if actual != batch.records[transaction_id]]
    if conflicts:
        raise BatchConflictError(
            "EXISTING_TRANSACTION_CONFLICT", "An existing transaction_id has different canonical source content.",
            rejected_rows=len(conflicts), issues=[{"transaction_id": key, "code": "EXISTING_ID_CONTENT_MISMATCH"} for key in conflicts[:20]],
        )
    exact_ids = sorted(existing_records)
    new_ids = sorted(set(ids) - set(exact_ids))
    new_records = {key: batch.records[key] for key in new_ids}

    new_product_ids = sorted({record[6] for record in new_records.values()})
    new_store_ids = sorted({record[4] for record in new_records.values()})
    product_existing = {}
    if new_product_ids:
        cursor.execute("SELECT product_id,product_category,product_type,product_detail FROM analytics.dim_products WHERE product_id = ANY(%s)", (new_product_ids,))
        product_existing = {int(r[0]): tuple(r) for r in cursor.fetchall()}
    store_existing = {}
    if new_store_ids:
        cursor.execute("SELECT store_id,store_location FROM analytics.dim_stores WHERE store_id = ANY(%s)", (new_store_ids,))
        store_existing = {int(r[0]): tuple(r) for r in cursor.fetchall()}
    expected_products = {key: (key, next(r[8] for r in new_records.values() if r[6] == key),
                               next(r[9] for r in new_records.values() if r[6] == key),
                               next(r[10] for r in new_records.values() if r[6] == key)) for key in new_product_ids}
    expected_stores = {key: (key, next(r[5] for r in new_records.values() if r[4] == key)) for key in new_store_ids}
    product_conflicts = [key for key, value in product_existing.items() if value != expected_products[key]]
    store_conflicts = [key for key, value in store_existing.items() if value != expected_stores[key]]
    if product_conflicts or store_conflicts:
        issues = ([{"product_id": key, "code": "PRODUCT_METADATA_CONFLICT"} for key in product_conflicts[:20]] +
                  [{"store_id": key, "code": "STORE_METADATA_CONFLICT"} for key in store_conflicts[:20]])
        raise BatchConflictError("DIMENSION_METADATA_CONFLICT", "Existing product or store metadata conflicts with the batch.", rejected_rows=len(product_conflicts) + len(store_conflicts), issues=issues)

    existing_date_rows = {}
    candidate_dates = sorted({record[1] for record in new_records.values()})
    if candidate_dates:
        cursor.execute("SELECT calendar_date,year,month,year_month,quarter,week,day_name,day_of_week,is_weekend FROM analytics.dim_date WHERE calendar_date = ANY(%s)", (candidate_dates,))
        existing_date_rows = {r[0]: tuple(r) for r in cursor.fetchall()}
    for transaction_id, record in new_records.items():
        actual = existing_date_rows.get(record[1])
        if actual is not None and actual != (record[1], *record[12:14], record[14], *record[15:20]):
            raise BatchConflictError("DATE_DIMENSION_CONFLICT", "Existing date attributes conflict with the batch.", rejected_rows=1,
                                     issues=[{"transaction_id": transaction_id, "code": "DATE_METADATA_CONFLICT"}])

    existing_times = {}
    candidate_times = sorted({record[2] for record in new_records.values()})
    if candidate_times:
        cursor.execute("SELECT transaction_time,hour,time_period FROM analytics.dim_time WHERE transaction_time = ANY(%s)", (candidate_times,))
        existing_times = {r[0]: tuple(r) for r in cursor.fetchall()}
    for transaction_id, record in new_records.items():
        time_key = record[2]
        expected_time = (time_key, record[20], record[21])
        if time_key in existing_times and existing_times[time_key] != expected_time:
            raise BatchConflictError("TIME_DIMENSION_CONFLICT", "Existing time attributes conflict with the batch.", rejected_rows=1,
                                     issues=[{"transaction_id": transaction_id, "code": "TIME_METADATA_CONFLICT"}])
        if time_key not in existing_times and classify_time_period(time_key) != record[21]:
            raise BatchConflictError("TIME_FEATURE_CONFLICT", "Time period does not match the approved PRD bands.", rejected_rows=1)

    cursor.execute("SELECT calendar_date FROM analytics.dim_date ORDER BY calendar_date")
    all_existing_dates = [row[0] for row in cursor.fetchall()]
    if all_existing_dates and (all_existing_dates[-1] - all_existing_dates[0]).days + 1 != len(all_existing_dates):
        raise BatchConflictError("EXISTING_CALENDAR_GAP", "Existing date dimension is not continuous; batch was rejected for review.")
    if candidate_dates:
        combined_min = min([*all_existing_dates, *candidate_dates]) if all_existing_dates else min(candidate_dates)
        combined_max = max([*all_existing_dates, *candidate_dates]) if all_existing_dates else max(candidate_dates)
        current_date_set = set(all_existing_dates)
        date_rows = [_date_row(date.fromordinal(ordinal))
                     for ordinal in range(combined_min.toordinal(), combined_max.toordinal() + 1)
                     if date.fromordinal(ordinal) not in current_date_set]
    else:
        date_rows = []

    product_rows = [expected_products[key] for key in new_product_ids if key not in product_existing]
    store_rows = [expected_stores[key] for key in new_store_ids if key not in store_existing]
    time_rows = sorted({(record[2], record[20], record[21]) for record in new_records.values()} - set(existing_times.values()))
    return {
        "before": before, "candidate_ids": ids, "existing_exact_ids": exact_ids,
        "new_ids": new_ids, "new_records": new_records,
        "product_rows": product_rows, "store_rows": store_rows,
        "date_rows": date_rows, "time_rows": time_rows,
        "within_batch_duplicate_excess_rows": batch.within_batch_duplicate_excess,
        "source_rows": batch.raw_row_count,
        "unique_candidate_ids": len(ids), "existing_exact_duplicates": len(exact_ids),
        "new_transactions": len(new_ids),
        "candidate_quantity": sum(record[3] for record in new_records.values()),
        "candidate_revenue": sum((record[11] for record in new_records.values()), Decimal("0.00")),
    }
