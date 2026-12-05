"""Extract and fully validate the approved final analytical CSV."""
from __future__ import annotations

import hashlib
import time
from decimal import Decimal

import pandas as pd

from analytics.scripts.preprocess import (
    FEATURE_COLUMNS, REQUIRED_COLUMNS, engineer_features, load_transactions,
    normalize_prices, normalize_text, standardize_data_types, validate_integrity,
)
from .config import EXPECTED_SOURCE_SHA256, SOURCE


def sha256_file(path=SOURCE) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def extract_and_validate() -> tuple[pd.DataFrame, dict]:
    started = time.perf_counter()
    phase_timings = {}
    phase_started = time.perf_counter()
    actual_hash = sha256_file()
    if actual_hash != EXPECTED_SOURCE_SHA256:
        raise ValueError("SHA-256 final dataset tidak cocok dengan DATA-05")
    full = pd.read_csv(SOURCE, dtype=str, keep_default_na=False, encoding="utf-8")
    phase_timings["source_hash_and_read"] = round(time.perf_counter() - phase_started, 6)
    if tuple(full.columns) != FEATURE_COLUMNS:
        raise ValueError("Kolom atau urutan final dataset tidak sesuai kontrak DATA-03")
    phase_started = time.perf_counter()
    original = load_transactions(full.loc[:, list(REQUIRED_COLUMNS)])
    typed = standardize_data_types(original)
    typed["transaction_qty"] = typed["transaction_qty"].map(int)
    typed, text_changes = normalize_text(typed)
    typed, price_diagnostics = normalize_prices(typed)
    integrity = validate_integrity(typed)
    phase_timings["source_validation_and_standardization"] = round(time.perf_counter() - phase_started, 6)
    phase_started = time.perf_counter()
    enriched, _feature_validation = engineer_features(typed)
    # Compare every stored derived value to an independently regenerated value.
    for index, row in enriched.iterrows():
        raw = full.iloc[index]
        expected = {
            "revenue": Decimal(raw["revenue"]), "year": int(raw["year"]),
            "month": int(raw["month"]), "year_month": raw["year_month"],
            "quarter": int(raw["quarter"]), "week": raw["week"],
            "day_name": raw["day_name"], "day_of_week": int(raw["day_of_week"]),
            "is_weekend": raw["is_weekend"].lower() == "true",
            "hour": int(raw["hour"]), "time_period": raw["time_period"],
        }
        for column, value in expected.items():
            actual = row[column]
            if column == "revenue":
                actual = Decimal(actual).quantize(Decimal("0.01"))
            if actual != value:
                raise ValueError(f"Derived feature mismatch at source row {index + 2}, field {column}")
    phase_timings["feature_generation_and_validation"] = round(time.perf_counter() - phase_started, 6)
    phase_started = time.perf_counter()
    source_rows = []
    for row in enriched.itertuples(index=False, name=None):
        source_rows.append(tuple(row))
    source_rows.sort(key=lambda record: record[0])
    products = (enriched[["product_id", "product_category", "product_type", "product_detail"]]
                .drop_duplicates().sort_values("product_id"))
    stores = enriched[["store_id", "store_location"]].drop_duplicates().sort_values("store_id")
    dates = enriched[["transaction_date", "year", "month", "year_month", "quarter", "week",
                      "day_name", "day_of_week", "is_weekend"]].drop_duplicates().sort_values("transaction_date")
    times = enriched[["transaction_time", "hour", "time_period"]].drop_duplicates().sort_values("transaction_time")
    phase_timings["dimension_transformation"] = round(time.perf_counter() - phase_started, 6)
    revenue = sum((Decimal(x) for x in enriched["revenue"]), Decimal("0.00"))
    stats = {
        "sha256": actual_hash, "rows": len(enriched), "columns": len(full.columns),
        "unique_transaction_ids": int(enriched.transaction_id.nunique()),
        "products": len(products), "stores": len(stores), "dates": len(dates), "times": len(times),
        "categories": int(enriched.product_category.nunique()), "product_types": int(enriched.product_type.nunique()),
        "quantity": int(enriched.transaction_qty.sum()), "revenue": f"{revenue:.2f}",
        "date_min": str(enriched.transaction_date.min()), "date_max": str(enriched.transaction_date.max()),
        "text_changes": text_changes, "price_diagnostics": {k: str(v) for k, v in price_diagnostics.items()},
        "integrity": integrity, "extract_validation_seconds": round(time.perf_counter() - started, 3),
        "timings_seconds": phase_timings,
    }
    return enriched, {"stats": stats, "products": products, "stores": stores, "dates": dates,
                      "times": times, "source_rows": source_rows}
