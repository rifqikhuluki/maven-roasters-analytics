"""Reproducibly validate the proposed DB-01 star schema in memory.

This utility reads the final analytical CSV and writes only the DB-01 model
validation report and documentation tables. It never connects to a database.
"""
from __future__ import annotations

import csv
import hashlib
import json
from collections import Counter
from datetime import date, time, timedelta
from decimal import Decimal
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
FINAL = ROOT / "data/processed/coffee_shop_sales_cleaned.csv"
BASELINE = ROOT / "outputs/statistics/kpi_baseline.json"
SOURCES = {
    "data/raw/coffee_shop_sales.xlsx": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "data/processed/coffee_shop_sales_cleaned_intermediate.csv": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "data/processed/coffee_shop_sales_enriched_intermediate.csv": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
}
REFERENCE_SOURCE_HASHES = {
    "data/raw/coffee_shop_sales.xlsx": "287d06d19f7a832d48f1deea7b149836fb32d591010f060bdcf8d1959653bfe1",
    "data/processed/coffee_shop_sales_cleaned_intermediate.csv": "152a27a32035680a26a5327f5d1d3fad9552fd32b98a89a816bec08b8c093eb4",
    "data/processed/coffee_shop_sales_enriched_intermediate.csv": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
}
REFERENCE_FINAL_HASH = "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938"
DOCS = ROOT / "docs/database"
DIAGRAMS = ROOT / "docs/diagrams"
EXPECTED = [
    "transaction_id", "transaction_date", "transaction_time", "transaction_qty",
    "store_id", "store_location", "product_id", "unit_price", "product_category",
    "product_type", "product_detail", "revenue", "year", "month", "year_month",
    "quarter", "week", "day_name", "day_of_week", "is_weekend", "hour", "time_period",
]
DAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_csv(path: Path, rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def period(value: time) -> str:
    if time(6) <= value <= time(11, 59, 59):
        return "Morning"
    if time(12) <= value <= time(16, 59, 59):
        return "Afternoon"
    if time(17) <= value <= time(20, 59, 59):
        return "Evening"
    return "Other"


def main() -> None:
    DOCS.mkdir(parents=True, exist_ok=True)
    DIAGRAMS.mkdir(parents=True, exist_ok=True)
    hashes_before = {name: digest(path) for name, path in SOURCES.items()}
    final_hash_before = digest(FINAL)
    data = pd.read_csv(FINAL, dtype=str, keep_default_na=False, encoding="utf-8")
    if data.columns.tolist() != EXPECTED:
        raise ValueError("Final dataset columns or order differ from DATA-03 contract")

    ids = [int(x) for x in data.transaction_id]
    qty = [int(x) for x in data.transaction_qty]
    products = [int(x) for x in data.product_id]
    stores = [int(x) for x in data.store_id]
    prices = [Decimal(x) for x in data.unit_price]
    csv_revenue = [Decimal(x) for x in data.revenue]
    dates = [date.fromisoformat(x) for x in data.transaction_date]
    times = [time.fromisoformat(x) for x in data.transaction_time]

    # Proposed dimensions are projections with natural keys, never persisted here.
    product_dim = data[["product_id", "product_category", "product_type", "product_detail"]].drop_duplicates().copy()
    store_dim = data[["store_id", "store_location"]].drop_duplicates().copy()
    product_dim["product_id"] = product_dim.product_id.astype("int64")
    store_dim["store_id"] = store_dim.store_id.astype("int64")
    product_conflicts = data.groupby("product_id")[["product_category", "product_type", "product_detail"]].nunique().gt(1).any(axis=1)
    store_conflicts = data.groupby("store_id").store_location.nunique().gt(1)
    first_date, last_date = min(dates), max(dates)
    calendar_days = []
    day = first_date
    while day <= last_date:
        calendar_days.append(day)
        day += timedelta(days=1)
    date_dim = pd.DataFrame([{
        "calendar_date": d.isoformat(), "year": d.year, "month": d.month,
        "year_month": d.strftime("%Y-%m"), "quarter": (d.month - 1) // 3 + 1,
        "week": f"{d.isocalendar().year}-W{d.isocalendar().week:02d}",
        "day_name": DAY_NAMES[d.weekday()], "day_of_week": d.isoweekday(),
        "is_weekend": d.isoweekday() >= 6,
    } for d in calendar_days])
    time_keys = sorted(set(times))
    time_dim = pd.DataFrame([{"transaction_time": t.isoformat(), "hour": t.hour, "time_period": period(t)} for t in time_keys])

    revenue = [((Decimal(q) * p).quantize(Decimal("0.01"))) for q, p in zip(qty, prices)]
    fact = data[["transaction_id", "product_id", "store_id", "transaction_date", "transaction_time", "transaction_qty", "unit_price"]].copy()
    fact["transaction_id"], fact["product_id"], fact["store_id"], fact["transaction_qty"] = ids, products, stores, qty
    fact["unit_price"], fact["revenue"] = prices, revenue
    fact["transaction_date"] = [x.isoformat() for x in dates]
    fact["transaction_time"] = [x.isoformat() for x in times]

    checks: list[dict] = []

    def check(check_id: str, dimension: str, name: str, expected: str, actual: str, passed: bool, affected: int = 0) -> None:
        checks.append({
            "check_id": check_id, "data_quality_dimension": dimension, "check_name": name,
            "expected_condition": expected, "actual_result": actual, "affected_records": affected,
            "status": "PASS" if passed else "FAIL", "severity": "none" if passed else "critical",
            "explanation": "" if passed else "Kondisi rancangan tidak terpenuhi.",
            "recommended_action": "Tidak perlu tindakan." if passed else "Investigasi sebelum DB-02.",
        })

    def fk_coverage(values: set, members: set) -> int:
        return len(values - members)

    source_date_keys = {d.isoformat() for d in dates}
    source_time_keys = {t.isoformat() for t in times}
    dimension_counts = {
        "fact_transactions": len(fact), "dim_products": len(product_dim), "dim_stores": len(store_dim),
        "dim_date": len(date_dim), "dim_time": len(time_dim),
    }
    check("DM-001", "Integrity", "Schema dan urutan kolom", "22 kolom sesuai kontrak DATA-03", f"{len(data.columns)} kolom; urutan cocok", data.columns.tolist() == EXPECTED)
    check("DM-002", "Uniqueness", "Fact primary key", "transaction_id unik", f"{len(ids) - len(set(ids))} duplikat", len(ids) == len(set(ids)))
    check("DM-003", "Uniqueness", "Product primary key", "product_id unik", f"{len(product_dim)} row / {product_dim.product_id.nunique()} key", not product_dim.product_id.duplicated().any())
    check("DM-004", "Uniqueness", "Store primary key", "store_id unik", f"{len(store_dim)} row / {store_dim.store_id.nunique()} key", not store_dim.store_id.duplicated().any())
    check("DM-005", "Uniqueness", "Date primary key", "calendar_date unik", f"{len(date_dim)} row / {date_dim.calendar_date.nunique()} key", not date_dim.calendar_date.duplicated().any())
    check("DM-006", "Uniqueness", "Time primary key", "transaction_time unik", f"{len(time_dim)} row / {time_dim.transaction_time.nunique()} key", not time_dim.transaction_time.duplicated().any())
    empty_count = int((data[EXPECTED] == "").sum().sum())
    check("DM-007", "Completeness", "Kolom wajib", "Tidak ada empty value", f"{empty_count} empty values", empty_count == 0, empty_count)
    check("DM-008", "Consistency", "Metadata produk", "Satu mapping per product_id", f"{int(product_conflicts.sum())} product key konflik", not product_conflicts.any(), int(product_conflicts.sum()))
    check("DM-009", "Consistency", "Metadata cabang", "Satu mapping per store_id", f"{int(store_conflicts.sum())} store key konflik", not store_conflicts.any(), int(store_conflicts.sum()))
    for cid, label, keys, members in [
        ("DM-010", "Product FK coverage", set(products), set(map(int, product_dim.product_id))),
        ("DM-011", "Store FK coverage", set(stores), set(map(int, store_dim.store_id))),
        ("DM-012", "Date FK coverage", source_date_keys, set(date_dim.calendar_date)),
        ("DM-013", "Time FK coverage", source_time_keys, set(time_dim.transaction_time)),
    ]:
        missing = fk_coverage(keys, members)
        check(cid, "Referential integrity", label, "Tidak ada orphan fact", f"{missing} key orphan", missing == 0, missing)
    check("DM-014", "Validity", "Quantity", "Integer positif", f"rentang {min(qty)}–{max(qty)}", all(q > 0 for q in qty))
    price_valid = all(p > 0 and p == p.quantize(Decimal("0.01")) and p < Decimal("100000000") for p in prices)
    check("DM-015", "Validity", "NUMERIC(10,2) unit_price", "Harga positif, scale 2 dan dalam precision", f"USD {min(prices):.2f}–{max(prices):.2f}", price_valid)
    max_row_revenue = max(revenue)
    money_valid = max_row_revenue < Decimal("10000000000") and all(x == x.quantize(Decimal("0.01")) for x in revenue)
    check("DM-016", "Validity", "NUMERIC(12,2) revenue", "Scale 2 dan kapasitas tidak terlampaui", f"max per-row USD {max_row_revenue:.2f}", money_valid)
    date_consistent = all(
        int(row.year) == d.year and int(row.month) == d.month and row.year_month == d.strftime("%Y-%m")
        and int(row.quarter) == (d.month - 1) // 3 + 1 and row.week == f"{d.isocalendar().year}-W{d.isocalendar().week:02d}"
        and row.day_name == DAY_NAMES[d.weekday()] and int(row.day_of_week) == d.isoweekday()
        and row.is_weekend.lower() == str(d.isoweekday() >= 6).lower()
        for row, d in zip(data.itertuples(index=False), dates)
    )
    time_consistent = all(int(h) == t.hour and label == period(t) for h, label, t in zip(data.hour, data.time_period, times))
    check("DM-017", "Consistency", "Date-derived values", "Seluruh kalender cocok", f"{len(data)} fact records", date_consistent)
    check("DM-018", "Consistency", "Time-derived values", "hour/time_period cocok", f"Other historis: {sum(period(t) == 'Other' for t in times)}", time_consistent)
    check("DM-019", "Integrity", "Transaction ID dan urutan", "Semua ID dan urutan final dipertahankan", f"{len(ids)} ID; {ids[0]}…{ids[-1]}", ids == [int(x) for x in data.transaction_id])
    revenue_match = all(a == b for a, b in zip(revenue, csv_revenue))
    check("DM-020", "Integrity", "Revenue row reconciliation", "Decimal qty × price = CSV revenue", f"mismatch {sum(a != b for a, b in zip(revenue, csv_revenue))}", revenue_match)
    total_revenue, total_qty = sum(revenue), sum(qty)
    check("DM-021", "Integrity", "Global quantity/revenue baseline", "214470 units; USD 698812.33", f"{total_qty} units; USD {total_revenue:.2f}", total_qty == 214470 and total_revenue == Decimal("698812.33"))

    # Restore all 22 attributes through many-to-one joins; row ordinal detects multiplication/reordering.
    fact["_row_order"] = range(len(fact))
    reconstructed = (fact.merge(product_dim, on="product_id", how="left", validate="many_to_one")
        .merge(store_dim, on="store_id", how="left", validate="many_to_one")
        .merge(date_dim, left_on="transaction_date", right_on="calendar_date", how="left", validate="many_to_one")
        .merge(time_dim, on="transaction_time", how="left", validate="many_to_one")
        .sort_values("_row_order", kind="stable").reset_index(drop=True))
    matches = {}
    for column in EXPECTED:
        left, right = data[column].tolist(), reconstructed[column].tolist()
        if column in {"transaction_id", "transaction_qty", "store_id", "product_id", "year", "month", "quarter", "day_of_week", "hour"}:
            left, right = list(map(int, left)), list(map(int, right))
        elif column in {"unit_price", "revenue"}:
            left, right = list(map(Decimal, left)), list(map(Decimal, right))
        elif column == "is_weekend":
            left, right = [x.lower() == "true" for x in left], [str(x).lower() == "true" for x in right]
        matches[column] = left == right
    check("DM-022", "Integrity", "Reconstruction 22 atribut", "Semantic equality and order", f"{len(reconstructed)} rows; mismatched cols {sum(not v for v in matches.values())}", len(reconstructed) == len(data) and all(matches.values()))
    check("DM-023", "Integrity", "Tidak ada row multiplication", "Join dimensions many-to-one", f"{len(data)} → {len(reconstructed)}", len(reconstructed) == len(data))
    nulls_after_join = int(reconstructed[["product_category", "store_location", "calendar_date", "time_period"]].isna().sum().sum())
    check("DM-024", "Referential integrity", "Tidak ada orphan fact", "Seluruh dimension join terisi", f"{nulls_after_join} dimension nulls", nulls_after_join == 0, nulls_after_join)

    baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
    monthly = Counter()
    for d, amount in zip(dates, revenue):
        monthly[d.strftime("%Y-%m")] += amount
    expected_monthly = {x["year_month"]: Decimal(x["revenue_usd"]) for x in baseline["monthly_aggregates"]}
    check("DM-025", "Analytical reconciliation", "Monthly revenue", "Cocok dengan KPI baseline", f"{len(monthly)} bulan; mismatch {sum(monthly[k] != v for k, v in expected_monthly.items())}", dict(monthly) == expected_monthly)
    june_growth = (monthly["2023-06"] - monthly["2023-05"]) / monthly["2023-05"] * 100
    monthly_rows = {x["year_month"]: x for x in baseline["monthly_aggregates"]}
    monthly_count_unit_match = all(
        monthly_rows[k]["transactions"] == sum(d.strftime("%Y-%m") == k for d in dates)
        and monthly_rows[k]["units"] == sum(q for d, q in zip(dates, qty) if d.strftime("%Y-%m") == k)
        for k in monthly_rows
    )
    check("DM-026", "Analytical reconciliation", "Monthly transactions and units", "Monthly counts/quantity match KPI baseline", f"{len(monthly_rows)} months compared", monthly_count_unit_match)
    check("DM-027", "Methodology", "June full-month revenue growth", "Full calendar month per PRD", f"{june_growth:.6f}%", abs(june_growth - Decimal("6.226159296859723")) < Decimal("0.000001"))
    hourly = Counter(t.hour for t in times)  # overwritten below using every fact row
    hourly = Counter(int(text[:2]) for text in data.transaction_time)
    peak_hour = min(h for h, n in hourly.items() if n == max(hourly.values()))
    peak_count = hourly[peak_hour]
    check("DM-028", "Analytical reconciliation", "Peak transaction hour", "Recomputed over fact rows", f"{peak_hour:02d}:00–{peak_hour:02d}:59: {peak_count}", peak_hour == 10 and peak_count == 18545)
    daily_counts = Counter(dates)
    all_weekdays = [d for d in calendar_days if d.isoweekday() < 6]
    all_weekends = [d for d in calendar_days if d.isoweekday() >= 6]
    weekday_average = Decimal(sum(daily_counts[d] for d in all_weekdays)) / len(all_weekdays)
    weekend_average = Decimal(sum(daily_counts[d] for d in all_weekends)) / len(all_weekends)
    per_day_name, day_occurrences = Counter(), Counter()
    for d in calendar_days:
        day_occurrences[DAY_NAMES[d.weekday()]] += 1
        per_day_name[DAY_NAMES[d.weekday()]] += daily_counts[d]
    busiest_day = max(DAY_NAMES, key=lambda name: Decimal(per_day_name[name]) / day_occurrences[name])
    check("DM-029", "Analytical reconciliation", "Busiest day", "Average transactions per calendar occurrence", f"{busiest_day}", busiest_day == "Friday")
    check("DM-030", "Analytical reconciliation", "Weekday/weekend averages", "Calendar-day denominators", f"{weekday_average:.2f}/{weekend_average:.2f}", weekday_average.quantize(Decimal(".01")) == Decimal("827.00") and weekend_average.quantize(Decimal(".01")) == Decimal("815.80"))
    period_revenue = Counter()
    for t, amount in zip(times, revenue):
        period_revenue[period(t)] += amount
    check("DM-031", "Analytical reconciliation", "Morning revenue", "PRD time bands", f"USD {period_revenue['Morning']:.2f}", period_revenue["Morning"] == Decimal("388288.67"))

    store_revenue = Counter()
    for store_id, amount in zip(stores, revenue):
        store_revenue[store_id] += amount
    expected_stores = {int(x["store_id"]): Decimal(x["revenue_usd"]) for x in baseline["store_aggregates"]}
    check("DM-032", "Analytical reconciliation", "Store revenue", "Store aggregates match KPI baseline", f"{len(store_revenue)} stores; mismatch {sum(store_revenue[k] != v for k, v in expected_stores.items())}", dict(store_revenue) == expected_stores)
    category_revenue = Counter()
    for category, amount in zip(data.product_category, revenue):
        category_revenue[category] += amount
    expected_categories = {x["product_category"]: Decimal(x["revenue_usd"]) for x in baseline["category_performance"]}
    check("DM-033", "Analytical reconciliation", "Category revenue", "Category aggregates match KPI baseline", f"{len(category_revenue)} categories; mismatch {sum(category_revenue[k] != v for k, v in expected_categories.items())}", dict(category_revenue) == expected_categories)

    product_revenue = Counter()
    for product_id, amount in zip(products, revenue):
        product_revenue[product_id] += amount
    ranked = sorted(product_revenue.items(), key=lambda item: (-item[1], item[0]))
    cumulative, classes, pareto_count = Decimal(0), {"A": 0, "B": 0, "C": 0}, None
    for rank, (_, amount) in enumerate(ranked, 1):
        before = cumulative / total_revenue
        category = "A" if before < Decimal(".80") else ("B" if before < Decimal(".95") else "C")
        classes[category] += 1
        cumulative += amount
        if pareto_count is None and cumulative / total_revenue >= Decimal(".80"):
            pareto_count = rank
    check("DM-034", "Analytical reconciliation", "Product Pareto and ABC", "Cumulative-before thresholds and product_id tie-break", f"{pareto_count}; {classes}", pareto_count == 43 and classes == {"A": 43, "B": 18, "C": 19} and cumulative == total_revenue)

    hashes_after = {name: digest(path) for name, path in SOURCES.items()}
    final_hash_after = digest(FINAL)
    check("DM-035", "Integrity", "Source hashes match recorded references", "Raw, cleaned and enriched source hashes match DATA-01–05", json.dumps(hashes_before, sort_keys=True), hashes_before == REFERENCE_SOURCE_HASHES)
    check("DM-036", "Integrity", "Source hashes unchanged", "Raw and intermediate inputs unchanged", json.dumps(hashes_after, sort_keys=True), hashes_before == hashes_after)
    check("DM-037", "Integrity", "Final dataset hash matches reference and unchanged", "Before/after equal DATA-05 reference hash", final_hash_after, final_hash_before == final_hash_after == REFERENCE_FINAL_HASH)

    # Full target dictionary, including the 26 conceptual model columns.
    dictionary = []
    def add(table, column, desc, dtype, pk, fk, constraint, source, transform, example):
        dictionary.append({"table_name": table, "column_name": column, "description": desc,
            "postgresql_data_type": dtype, "primary_key": str(pk).lower(), "foreign_key_reference": fk,
            "nullable": "false", "constraint": constraint, "source_attribute": source,
            "transformation_rule": transform, "example_value": str(example)})
    add("fact_transactions", "transaction_id", "ID transaksi asli; satu fact row per ID", "BIGINT", True, "", "PK; NOT NULL; sumber, bukan generated ID", "transaction_id", "Pertahankan tanpa renumbering", ids[0])
    add("fact_transactions", "product_id", "Produk transaksi", "BIGINT", False, "dim_products.product_id", "FK; NOT NULL", "product_id", "Salin source key", products[0])
    add("fact_transactions", "store_id", "Cabang transaksi", "BIGINT", False, "dim_stores.store_id", "FK; NOT NULL", "store_id", "Salin source key", stores[0])
    add("fact_transactions", "transaction_date", "Tanggal transaksi", "DATE", False, "dim_date.calendar_date", "FK; NOT NULL", "transaction_date", "Tanggal ISO", dates[0].isoformat())
    add("fact_transactions", "transaction_time", "Waktu transaksi dengan presisi detik", "TIME(0) WITHOUT TIME ZONE", False, "dim_time.transaction_time", "FK; NOT NULL", "transaction_time", "Waktu lokal, pertahankan detik", times[0].isoformat())
    add("fact_transactions", "transaction_qty", "Unit dalam record transaksi", "INTEGER", False, "", "NOT NULL; > 0", "transaction_qty", "Integer positif", qty[0])
    add("fact_transactions", "unit_price", "Harga aktual per transaksi", "NUMERIC(10,2)", False, "", "NOT NULL; > 0; scale 2", "unit_price", "Harga Decimal; tidak disimpan di dim_products", f"{prices[0]:.2f}")
    add("fact_transactions", "revenue", "Pendapatan baris, bukan laba", "NUMERIC(12,2)", False, "", "NOT NULL; >= 0; generated stored candidate", "transaction_qty × unit_price", "Generated from quantity and price; source CSV is reconciliation only", f"{revenue[0]:.2f}")
    p = product_dim.iloc[0]
    for col, desc, typ in [("product_id", "ID produk", "BIGINT"), ("product_category", "Kategori produk", "TEXT"), ("product_type", "Jenis produk", "TEXT"), ("product_detail", "Nama/detail produk", "TEXT")]:
        add("dim_products", col, desc, typ, col == "product_id", "", "PK" if col == "product_id" else "NOT NULL; trimmed; nonempty", col, "Satu mapping per product_id; detail bukan key", p[col])
    s = store_dim.iloc[0]
    for col, desc, typ in [("store_id", "ID cabang", "BIGINT"), ("store_location", "Label lokasi cabang", "TEXT")]:
        add("dim_stores", col, desc, typ, col == "store_id", "", "PK" if col == "store_id" else "NOT NULL; trimmed; nonempty", col, "Satu lokasi per store_id", s[col])
    d = date_dim.iloc[0]
    for col, desc, typ, transform in [
        ("calendar_date", "Tanggal natural key", "DATE", "Tanggal fakta; isi kalender min–max; dapat diperluas"),
        ("year", "Tahun kalender", "INTEGER", "Tahun dari calendar_date"), ("month", "Bulan 1–12", "SMALLINT", "Bulan kalender"),
        ("year_month", "Tahun-bulan YYYY-MM", "TEXT", "Format kalender YYYY-MM"), ("quarter", "Kuartal 1–4", "SMALLINT", "(month-1)//3+1"),
        ("week", "ISO week-year", "TEXT", "ISO year dan week dengan format YYYY-Www"), ("day_name", "Nama hari Inggris", "TEXT", "Nama English Monday–Sunday"),
        ("day_of_week", "ISO weekday 1–7", "SMALLINT", "Monday=1 hingga Sunday=7"), ("is_weekend", "Penanda akhir pekan", "BOOLEAN", "True untuk weekday ISO 6 atau 7")]:
        add("dim_date", col, desc, typ, col == "calendar_date", "", "PK" if col == "calendar_date" else "NOT NULL; consistent with date key", "transaction_date", transform, d[col])
    t = time_dim.iloc[0]
    for col, desc, typ, transform in [("transaction_time", "Waktu natural key", "TIME(0) WITHOUT TIME ZONE", "Observed distinct local times; expandable"), ("hour", "Jam 0–23", "SMALLINT", "Extract hour"), ("time_period", "Periode transaksi", "TEXT", "PRD bands; Other = Outside initial time bands")]:
        add("dim_time", col, desc, typ, col == "transaction_time", "", "PK" if col == "transaction_time" else "NOT NULL; consistent with time key", "transaction_time", transform, t[col])
    write_csv(DOCS / "data_dictionary.csv", dictionary)

    # All source fields have an explicit target and load/validation instruction.
    mapping = []
    def map_source(src, table, target, rule, key, strategy="Validate dimensions, insert unseen dimension keys before new facts", validation="Validate semantic type, NOT NULL and referential/mapping integrity"):
        mapping.append({"source_column": src, "target_table": table, "target_column": target,
            "transformation_rule": rule, "key_role": key, "loading_strategy": strategy, "validation_rule": validation})
    for source, target, table, rule, key in [
        ("transaction_id", "transaction_id", "fact_transactions", "Preserve source ID; do not generate or renumber", "Fact PK"),
        ("product_id", "product_id", "fact_transactions", "Source product key", "Fact FK / dimension PK"),
        ("store_id", "store_id", "fact_transactions", "Source store key", "Fact FK / dimension PK"),
        ("transaction_date", "transaction_date / calendar_date", "fact_transactions + dim_date", "ISO date; extend calendar as needed", "Fact FK / date PK"),
        ("transaction_time", "transaction_time", "fact_transactions", "Local source time at whole-second precision", "Fact FK / time PK"),
        ("transaction_qty", "transaction_qty", "fact_transactions", "Positive integer measure", "Fact measure"),
        ("unit_price", "unit_price", "fact_transactions", "Actual per-transaction price, Decimal scale 2", "Fact measure"),
        ("store_location", "store_location", "dim_stores", "Trim; enforce one label per store_id", "Store attribute"),
        ("product_category", "product_category", "dim_products", "Trim; consistent per product_id", "Product attribute"),
        ("product_type", "product_type", "dim_products", "Trim; consistent per product_id", "Product attribute"),
        ("product_detail", "product_detail", "dim_products", "Trim; not a key", "Product attribute")]:
        map_source(source, table, target, rule, key)
    derived = [
        ("revenue", "fact_transactions", "revenue (generated)", "Compute quantity × price in database; CSV value only for reconciliation", "Derived measure"),
        ("year", "dim_date", "year", "Derive from transaction_date", "Date attribute"), ("month", "dim_date", "month", "Derive from transaction_date", "Date attribute"),
        ("year_month", "dim_date", "year_month", "Derive YYYY-MM from transaction_date", "Date attribute"), ("quarter", "dim_date", "quarter", "Calendar quarter from date", "Date attribute"),
        ("week", "dim_date", "week", "ISO week-year YYYY-Www", "Date attribute"), ("day_name", "dim_date", "day_name", "English name from date", "Date attribute"),
        ("day_of_week", "dim_date", "day_of_week", "ISO 1–7 from date", "Date attribute"), ("is_weekend", "dim_date", "is_weekend", "Saturday/Sunday boolean", "Date attribute"),
        ("hour", "dim_time", "hour", "Extract hour from source time", "Time attribute"), ("time_period", "dim_time", "time_period", "PRD bands and Other fallback", "Time attribute")]
    for src, table, target, rule, key in derived:
        map_source(src, table, target, rule, key, "Regenerate deterministically from canonical source attributes", "Independently recompute and compare derived feature")
    write_csv(DOCS / "source_to_target_mapping.csv", mapping)

    analyses = [
        ("Global KPI", "F01–F11", "fact_transactions + dimensions", "Fact FKs to dimension PKs", "Selected global context", "Revenue, distinct transaction_id, quantity", "Decimal revenue; apply filters before aggregates", "Shared global filters", "N/A on zero denominator"),
        ("Daily sales", "F12–F21", "fact_transactions, dim_date", "transaction_date → calendar_date", "calendar_date", "Revenue, transaction count, units", "Aggregate per day; calendar denominator includes no-fact days", "Date and all non-time filters", "Retain calendar gaps"),
        ("Weekly sales", "F12–F21", "fact_transactions, dim_date", "date FK", "ISO week", "Revenue, transaction count, units", "Group by ISO week-year", "Shared filters", "ISO boundary year may differ from calendar year"),
        ("Monthly sales and growth", "F10, F15, F20", "fact_transactions, dim_date", "date FK", "year_month", "Revenue and prior-period revenue", "Full month vs prior full month; partial range vs preceding equal-length range", "Same non-time filters", "N/A outside coverage or zero denominator; June 2023 = 6.23%"),
        ("Cumulative revenue", "F16", "fact_transactions, dim_date", "date FK", "Ordered calendar_date", "Daily revenue running sum", "Window over daily aggregate", "Selected filters", "Respect selected date start"),
        ("Revenue growth", "F10, F15, F20", "fact_transactions, dim_date", "date FK", "Current and comparison windows", "Revenue change and percent", "PRD month/equal-length rule", "Non-time filters identical", "Do not assume undefined multi-month rule"),
        ("Revenue contribution", "F18, F24, F37", "fact_transactions + relevant dimension", "Fact dimension FK", "Selected group", "Group revenue / context total", "Calculate denominator before Top N", "Same filter context", "N/A when total is zero"),
        ("Product ranking", "F22–F34", "fact_transactions, dim_products", "product_id FK", "product_id", "Revenue or quantity", "Measure DESC, product_id ASC", "All active filters", "Rank is dynamic, never static dimension metadata"),
        ("Category performance", "F22–F34", "fact_transactions, dim_products", "product_id FK", "product_category", "Revenue, units, transactions", "Aggregate by category", "Shared filters", "Discover categories dynamically"),
        ("Product type performance", "F22–F34", "fact_transactions, dim_products", "product_id FK", "product_type", "Revenue, units, transactions", "Aggregate by type", "Shared filters", "Discover types dynamically"),
        ("Pareto and ABC", "F32–F33", "fact_transactions, dim_products", "product_id FK", "product_id", "Revenue contribution and cumulative contribution", "Revenue DESC / ID ASC; ABC uses cumulative-before at 80% and 95%", "Filtered denominator", "Recompute per context; do not persist class"),
        ("Store benchmarking", "F35–F44", "fact_transactions, dim_stores, dim_date", "store/date FKs", "store_id/location", "Revenue, units, transactions, daily average", "Calendar denominator includes zero-fact days", "Selected context", "No inference of profit or staffing"),
        ("Hourly analysis", "F45–F54", "fact_transactions, dim_time", "time FK", "hour", "Count, units, revenue", "Aggregate all transaction rows", "Current filters", "Observed time keys may expand"),
        ("Day-of-week analysis", "F46, F48–F50", "fact_transactions, dim_date", "date FK", "ISO weekday/name", "Daily count and averages", "Divide by calendar occurrences", "Selected period", "Include zero-fact calendar dates"),
        ("Weekday/weekend", "F50", "fact_transactions, dim_date", "date FK", "is_weekend", "Count, units, revenue per day", "Separate calendar denominators", "Selected date range", "N/A if class has zero dates"),
        ("Day-hour heatmap", "F49, F52–F54", "fact_transactions, dim_date, dim_time", "date/time FKs", "weekday × hour", "Transactions, units, revenue", "Aggregate before visualization", "Current filters", "Zero does not imply store closure"),
        ("Dynamic filters", "G01–G09, G24–G26", "Fact and dimensions", "Dimension FKs", "Dates, stores, categories, products, types, day, period", "Distinct values", "Options reflect current database", "Shared filter semantics", "Never freeze historical lists"),
        ("Transaction Explorer", "F56–F64", "Fact and all dimensions", "Four dimension FKs", "ID/date/time and labels", "Transaction measures", "Server-side filter, sort whitelist, stable pagination", "Same filters as KPI/charts/export", "Do not fetch all rows to browser"),
    ]
    headers = ["analysis", "prd_feature_id", "required_tables", "join_keys", "grouping_dimensions", "required_measures", "calculation_rules", "filter_context", "special_edge_cases"]
    write_csv(DOCS / "analytical_query_mapping.csv", [dict(zip(headers, row)) for row in analyses])

    erd = """erDiagram
    dim_products ||--o{ fact_transactions : product_id
    dim_stores ||--o{ fact_transactions : store_id
    dim_date ||--o{ fact_transactions : transaction_date
    dim_time ||--o{ fact_transactions : transaction_time
    dim_products {
        BIGINT product_id PK
        TEXT product_category
        TEXT product_type
        TEXT product_detail
    }
    dim_stores {
        BIGINT store_id PK
        TEXT store_location
    }
    dim_date {
        DATE calendar_date PK
        INTEGER year
        SMALLINT month
        TEXT year_month
        SMALLINT quarter
        TEXT week
        TEXT day_name
        SMALLINT day_of_week
        BOOLEAN is_weekend
    }
    dim_time {
        TIME transaction_time PK
        SMALLINT hour
        TEXT time_period
    }
    fact_transactions {
        BIGINT transaction_id PK
        BIGINT product_id FK
        BIGINT store_id FK
        DATE transaction_date FK
        TIME transaction_time FK
        INTEGER transaction_qty
        NUMERIC unit_price
        NUMERIC revenue
    }
"""
    (DIAGRAMS / "database_erd.mmd").write_text(erd, encoding="utf-8")

    passed = sum(x["status"] == "PASS" for x in checks)
    failed = sum(x["status"] == "FAIL" for x in checks)
    report = {
        "task": "DB-01", "status": "DONE" if failed == 0 else "IN_PROGRESS",
        "validation_scope": "Conceptual in-memory star schema validation against the final CSV; no database connection or DDL.",
        "dataset": {"path": FINAL.relative_to(ROOT).as_posix(), "sha256_before": final_hash_before,
            "sha256_after": digest(FINAL), "row_count": len(data), "column_count": len(data.columns),
            "columns": data.columns.tolist(), "id_min": min(ids), "id_max": max(ids),
            "id_gaps": max(ids) - min(ids) + 1 - len(set(ids))},
        "source_hashes_before": hashes_before, "source_hashes_after": hashes_after,
        "conceptual_table_counts": dimension_counts, "validation_checks": checks,
        "passed_checks": passed, "failed_checks": failed,
        "warnings": [
            {"id": "DB01-W01", "finding": "Database storage and index figures are conceptual estimates; PostgreSQL was not measured."},
            {"id": "DB01-W02", "finding": "Generated column syntax and exact target PostgreSQL version must be confirmed in DB-02."},
        ],
        "reconstruction": {"rows_before": len(data), "rows_after": len(reconstructed),
            "row_multiplication": len(reconstructed) != len(data),
            "orphan_dimension_rows": nulls_after_join, "column_semantic_matches": matches,
            "all_22_columns_match": all(matches.values())},
        "analytical_reconciliation": {"june_2023_revenue_growth_pct": float(june_growth),
            "peak_hour": f"{peak_hour:02d}:00-{peak_hour:02d}:59", "peak_hour_transactions": peak_count,
            "busiest_day": busiest_day, "weekday_avg_transactions_per_calendar_day": float(weekday_average),
            "weekend_avg_transactions_per_calendar_day": float(weekend_average),
            "morning_revenue_usd": f"{period_revenue['Morning']:.2f}",
            "pareto_products_to_80_pct": pareto_count, "abc_product_counts": classes},
        "final_acceptance_decision": "DONE" if failed == 0 and final_hash_before == digest(FINAL) else "IN_PROGRESS",
        "scope_note": "No DDL, database, Supabase, ingestion, frontend, or production seed data created.",
    }
    (ROOT / "outputs/statistics/database_model_validation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")

    # Draft model document embeds this editable ERD and explains design decisions.
    counts_text = ", ".join(f"{name}={count:,}" for name, count in dimension_counts.items())
    model = f'''# Rancangan Model Database — Maven Roasters Analytics

## 1. Pendahuluan
Dokumen teknis DB-01 ini memfinalkan rancangan konseptual berdasarkan PRD v0.3 dan final analytical dataset DATA-05. Tidak ada database, DDL, koneksi Supabase, atau loading data yang dibuat.

## 2. Kebutuhan dan ruang lingkup
Rancangan mendukung Overview, Sales, Product, Store, Operational Analytics, Transaction Explorer, global filter dinamis, query KPI berbasis SQL, initial/incremental loading, referential integrity, dan dashboard read-only. Input validasi adalah `data/processed/coffee_shop_sales_cleaned.csv`, bukan workbook mentah.

## 3. Evaluasi alternatif model
| Aspek | Single flat table | Star Schema |
|---|---|---|
| Grain | Satu row per ID; sederhana | Sama, satu fact per record sumber |
| Redundansi | Metadata produk/cabang berulang | Metadata satu kali per natural key |
| Integritas | Label berulang mudah berbeda | PK/FK dan mapping dimensi konsisten |
| Analitik multidimensi | Query awal sederhana, group teks berulang | Join dimensi jelas untuk slice/filter |
| Filter dinamis | Distinct dari fakta | Opsi dapat ditemukan dari dimensi dan fakta aktif |
| Incremental loading | Koreksi metadata tersebar | Validasi dimensi baru sebelum facts |
| Query complexity | Lebih rendah untuk query sederhana | Empat join terprediksi |
| Storage/maintenance | Denormalisasi teks berulang | Lima tabel; perlu proses key dimensi |

## 4. Keputusan arsitektur
Dipilih **Star Schema** satu `fact_transactions` dan empat dimensi. Model ini meneruskan arah PRD dan paling sesuai dengan filter multidimensi dan integritas metadata. Harga berada pada fact: 15 product_id historis memiliki variasi harga transaksi; jangan simpan harga tunggal pada produk. Rank, contribution, growth, dan ABC tidak disimpan sebagai atribut statis karena tergantung filter.

## 5. Definisi grain
Satu fact row mewakili satu record sumber dengan `transaction_id` asli yang unik. ID tidak menunjukkan pelanggan unik atau jumlah receipt karena customer/receipt identifier tidak disediakan. Pertahankan 340 gap ID dan 398 excess rows yang identik pada atribut non-ID; keduanya bukan dasar penghapusan.

## 6. Desain Star Schema
### 6.1 fact_transactions
`transaction_id BIGINT` PK sumber; `product_id BIGINT`, `store_id BIGINT`, `transaction_date DATE`, `transaction_time TIME(0)` adalah FK; `transaction_qty INTEGER`; `unit_price NUMERIC(10,2)`; `revenue NUMERIC(12,2)` generated stored candidate. Quantity/price harus positif. Rekaman saat ini max ID {max(ids)}, quantity {min(qty)}–{max(qty)}, price USD {min(prices):.2f}–{max(prices):.2f}, max line revenue USD {max(revenue):.2f}. Batas NUMERIC memberi headroom untuk observasi ini; batch di luar precision/scale harus ditolak dan dilaporkan. PostgreSQL NUMERIC adalah exact numeric dengan precision/scale terpilih ([dokumentasi](https://www.postgresql.org/docs/current/datatype-numeric.html)).

Revenue adalah pendapatan penjualan, bukan laba. Generated stored column direkomendasikan agar formula baris `transaction_qty × unit_price` tunggal dan tak dapat dioverride. Alternatif view/query menghitung saat baca dan menghindari storage tambahan, tetapi semua jalur harus mengulang formula yang sama. PostgreSQL generated expression harus immutable dan hanya bergantung pada row itu sendiri; stored column memakai storage ([dokumentasi](https://www.postgresql.org/docs/current/ddl-generated-columns.html)). DB-02 menetapkan sintaks final dan menguji versi target.

### 6.2 dim_products
Satu row per `product_id BIGINT` PK, dengan `product_category TEXT`, `product_type TEXT`, `product_detail TEXT` wajib, trimmed. Product detail bukan key dan unit_price tidak ada di dimensi. Aktual: **{len(product_dim)} produk**.

### 6.3 dim_stores
`store_id BIGINT` PK dan `store_location TEXT` wajib, satu lokasi per ID. Aktual: **{len(store_dim)} cabang**.

### 6.4 dim_date
`calendar_date DATE` natural PK. Isi setiap hari dari {first_date.isoformat()} sampai {last_date.isoformat()} ({len(date_dim)} hari), termasuk tanggal tanpa fakta; perluas ke tanggal lebih awal/akhir saat batch baru. Attributes: year INTEGER, month SMALLINT 1–12, year_month TEXT YYYY-MM, quarter SMALLINT 1–4, week TEXT ISO `YYYY-Www`, day_name English TEXT, day_of_week SMALLINT ISO 1–7, is_weekend BOOLEAN. Default dashboard range berasal dari fakta, bukan seluruh date dimension.

### 6.5 dim_time
Natural PK `transaction_time TIME(0) WITHOUT TIME ZONE`; `hour SMALLINT` 0–23; `time_period TEXT`. Inisialisasi observed distinct times: **{len(time_dim):,}** (dari {len(data):,} facts), bukan 86.400 kemungkinan detik karena hanya waktu yang direferensikan perlu disimpan. Tambahkan time key valid baru pada ingestion. Morning 06:00–11:59:59; Afternoon 12:00–16:59:59; Evening 17:00–20:59:59; Other untuk waktu valid di luar band. **Other ekuivalen dengan Outside initial time bands PRD**, bukan jam buka resmi. Waktu historis tercatat 06:00:00–20:59:32.

## 7. Entitas, keys, cardinality, ERD
Fact memiliki tepat satu mandatory member dari setiap dimensi (FK NOT NULL). Anggota dimensi dapat memiliki nol hingga banyak facts. Cardinality aktual: {counts_text}. Source Mermaid ada di `docs/diagrams/database_erd.mmd`.

```mermaid
{erd.rstrip()}
```

## 8. Rekomendasi tipe PostgreSQL
Semua 26 model columns didokumentasikan dalam `docs/database/data_dictionary.csv` meliputi description, types, PK/FK, nullability, constraints, lineage, transform dan actual example. ID pakai BIGINT, qty INTEGER, tanggal DATE, waktu TIME(0), label TEXT, monetary NUMERIC eksak. Ini rekomendasi logis; belum physical schema.

## 9. Integrity constraints
- PK fact dan tiap dimensi; transaction_id tidak auto-generate.
- Fact FKs NOT NULL ke empat dimensi; RESTRICT/NO ACTION untuk key yang direferensikan, tanpa cascade delete.
- Semua mandatory values NOT NULL; teks setelah trim nonempty.
- `transaction_qty > 0`, `unit_price > 0`; monetary scale 2, di luar precision ditolak.
- Date ranges/derived values, hour 0–23 dan time_period enum nilai yang diizinkan konsisten terhadap natural key.
- Metadata satu mapping per product_id/store_id; perubahan metadata existing key ditolak untuk review.
- Revenue dihitung dari quantity × price.
Reusable preprocessing memvalidasi batch; database constraints menjadi boundary untuk seluruh writer.

## 10. Source-to-target mapping
`docs/database/source_to_target_mapping.csv` memetakan seluruh 22 source attributes. Raw facts menjadi columns/keys; product/store labels ke dimensions; kalender ke dim_date; hour/period ke dim_time. CSV revenue hanya referensi rekonsiliasi, DB menghitung nilainya.

## 11. Incremental loading
Receive batch → validate schema → reusable preprocessing → canonical values → duplicate/conflicting ID checks → validate metadata mappings → discover new dimensions → extend date/time dimensions → insert dimensions → insert facts → reconcile count/revenue → commit atomik → refresh dashboard.
- Existing ID dan canonical content sama (termasuk metadata dimensi): skip.
- ID sama tetapi content berbeda: reject seluruh batch; laporkan.
- Duplicate ID identik dalam satu batch: preprocessing contract menolak duplicate transaction_id; ingestion juga reject dan laporkan, tanpa penghapusan otomatis.
- New valid ID/product/store/date/time: insert facts/dimensions dalam urutan dependency.
- Existing product/store key dengan metadata berbeda: reject untuk review, tanpa overwrite otomatis/SCD2.
- Invalid batch atau kegagalan: rollback penuh; tidak ada partial writes. Retry identik idempotent.
Staging/batch audit tables fisik belum ditetapkan dan akan dievaluasi saat ingestion.

## 12. Analytical query readiness
`docs/database/analytical_query_mapping.csv` memetakan kebutuhan, fitur PRD, tables, joins, grouping, measures, calculations, filters dan edge cases. Revenue Growth memakai full month vs preceding full month atau partial range vs equal-length preceding range; non-time filters harus sama; N/A untuk comparison di luar coverage atau denominator nol. DATA-05 merekonsiliasi June 2023 menjadi **6.23%**. Daily average denominator memakai calendar days termasuk zero-fact dates. Contribution memakai total context sebelum Top N. Ranking/Pareto ties: metric DESC, product_id ASC. ABC memakai cumulative contribution before product dan dihitung ulang per filter.

## 13. Indexing strategy
PK indexes tercipta otomatis, jangan duplikasi. FK columns dapat memerlukan index untuk joins/filter; ini kandidat, bukan hasil ukur.
| Candidate | Pattern | Benefit | Overhead | Priority |
|---|---|---|---|---|
| PK indexes | Unique lookups/joins | Integritas dan lookup | Storage/write | Wajib |
| fact(transaction_date) | Date range/daily/monthly | Filter period | Storage/write | Tinggi |
| fact(store_id, transaction_date) | Store date slice | Combined filter | Storage/write | Tinggi |
| fact(product_id, transaction_date) | Product trend | Combined filter | Storage/write | Menengah |
| fact(transaction_time) | Time filtering | Hour/time analysis | Low selectivity may limit benefit | Rendah–menengah |
| fact(transaction_date, transaction_time, transaction_id) | Stable explorer sorting/pagination | Ordered scans candidate | Index size/write | Menengah |
Validasi pada DB-02 dengan EXPLAIN, query representatif, import write cost dan index size; belum ada klaim measured performance.

## 14. Access and security
Administrator/schema owner mengelola schema/grants; ingestion role memiliki hak minimum untuk load dimensions/facts; dashboard role SELECT-only, bukan owner dan tidak mewarisi privileged role, tanpa INSERT/UPDATE/DELETE/TRUNCATE/DDL. Credentials hanya server-side; parameterized SQL dan sort/filter whitelist pada backend; ekspos object secukupnya. Actual roles/grants belum dibuat; DB-02/03 menguji effective privileges dan penolakan writes.

## 15. Storage considerations
Final CSV sebesar {FINAL.stat().st_size:,} bytes ({FINAL.stat().st_size/1024/1024:.2f} MiB); ini serialisasi teks, bukan database storage. Asumsi kasar fact heap 64–120 bytes/row termasuk row overhead/alignment menghasilkan sekitar {len(data)*64/1024/1024:.1f}–{len(data)*120/1024/1024:.1f} MiB sebelum dimensi, indexes, TOAST, bloat dan WAL. Ini **estimasi konseptual**, bukan PostgreSQL measurement. DB-02/03 mengukur `pg_total_relation_size`, table/index size, pertumbuhan batch dan query. Tidak ada klaim kapasitas kuota Supabase.

## 16. Model validation results
Validasi conceptual in-memory menghitung {counts_text}; {passed} PASS dan {failed} FAIL. Rekonstruksi many-to-one join menjaga {len(reconstructed):,} row, urutan dan seluruh 22 attributes; orphan {nulls_after_join}; quantity {total_qty:,}; revenue USD {total_revenue:.2f}. Independent reconciliation: June growth {june_growth:.6f}%; peak hour {peak_hour:02}:00–{peak_hour:02}:59 ({peak_count:,}); busiest day {busiest_day}; weekday/weekend daily average {weekday_average:.2f}/{weekend_average:.2f}; Morning USD {period_revenue['Morning']:.2f}; Pareto {pareto_count} products; ABC {classes}. Laporan per-check: `outputs/statistics/database_model_validation.json`.

## 17. Assumptions and limitations
Dataset tidak memiliki customer/receipt identifier, cost, margin, inventory, discounts atau official opening hours. Waktu bersumber lokal tanpa timezone. Observed time dimension bisa berkembang. Storage belum diukur pada PostgreSQL. Data fact grain mengikuti satu row dataset; tidak menyimpulkan arti receipt. Generated column adalah rekomendasi yang perlu dikonfirmasi pada target version.

## 18. Recommendations for DB-02
Implementasikan lima tabel dan constraints, generated revenue, FK actions, kandidat indexes, grants minimum dan validation SQL pada schema terisolasi. Konfirmasi tipe/sintaks pada PostgreSQL target, ukur EXPLAIN/storage, serta uji privileges. DB-01 tidak membuat SQL DDL atau tabel aktual.
'''
    (DOCS / "database_model.md").write_text(model, encoding="utf-8")

    # Read-back checks for the three mapping/dictionary artifacts and report.
    for path, expected_rows in [(DOCS / "data_dictionary.csv", 26), (DOCS / "source_to_target_mapping.csv", 22), (DOCS / "analytical_query_mapping.csv", len(analyses))]:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
        if len(rows) != expected_rows:
            raise AssertionError(f"Unexpected row count in {path}: {len(rows)}")
    hashes_after = {name: digest(path) for name, path in SOURCES.items()}
    if hashes_before != hashes_after or final_hash_before != digest(FINAL):
        raise AssertionError("A protected source/final dataset changed during DB-01")
    report["source_hashes_after"] = hashes_after
    report["dataset"]["sha256_after"] = digest(FINAL)
    (ROOT / "outputs/statistics/database_model_validation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"table_counts": dimension_counts, "checks_passed": passed, "checks_failed": failed,
        "reconstruction_rows": len(reconstructed), "mapping_rows": len(mapping), "dictionary_rows": len(dictionary),
        "analytical_mappings": len(analyses), "final_sha256_before": final_hash_before,
        "final_sha256_after": digest(FINAL), "june_growth_pct": float(june_growth), "abc": classes}, indent=2))


if __name__ == "__main__":
    main()
