"""Strict, reusable validation and canonicalization for incremental CSV batches."""
from __future__ import annotations

import hashlib
import time
from dataclasses import dataclass
from datetime import date, time as clock_time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import pandas as pd

from analytics.scripts.preprocess import (
    FEATURE_COLUMNS, REQUIRED_COLUMNS, INTEGER_COLUMNS, PreprocessingError,
    engineer_features, load_transactions, normalize_prices, normalize_text,
    standardize_data_types, validate_integrity,
)

MAX_BIGINT = 2**63 - 1
MAX_INTEGER = 2**31 - 1
MAX_PRICE = Decimal("99999999.99")
MAX_REVENUE = Decimal("9999999999.99")
CENT = Decimal("0.01")


class BatchValidationError(ValueError):
    """A batch-level rejection that never contains credential information."""

    def __init__(self, code: str, message: str, *, rejected_rows: int = 0, issues: list[dict] | None = None):
        self.code = code
        self.rejected_rows = rejected_rows
        self.issues = issues or []
        super().__init__(message)


class BatchConflictError(BatchValidationError):
    """A canonical ID or dimension mapping conflicts with database state."""


@dataclass
class ValidatedBatch:
    path: Path
    sha256: str
    input_format: str
    raw_row_count: int
    within_batch_duplicate_excess: int
    frame: pd.DataFrame
    enriched: pd.DataFrame
    records: dict[int, tuple]
    duplicate_detection_seconds: float
    timings: dict[str, float]
    diagnostics: dict[str, Any]


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _canonical_source_tuple(row: pd.Series) -> tuple:
    return (
        int(row.transaction_id), row.transaction_date, row.transaction_time,
        int(row.transaction_qty), int(row.store_id), row.store_location,
        int(row.product_id), Decimal(row.unit_price), row.product_category,
        row.product_type, row.product_detail,
    )


def canonical_enriched_records(frame: pd.DataFrame) -> dict[int, tuple]:
    """Return source + derived values in the approved 22-field order."""
    records: dict[int, tuple] = {}
    for values in frame.itertuples(index=False, name=None):
        row = list(values)
        row[0] = int(row[0]); row[3] = int(row[3]); row[4] = int(row[4]); row[6] = int(row[6])
        row[7] = Decimal(row[7]).quantize(CENT); row[11] = Decimal(row[11]).quantize(CENT)
        for index in (12, 13, 15, 18, 20):
            row[index] = int(row[index])
        row[19] = bool(row[19])
        records[row[0]] = tuple(row)
    return records


def _parse_supplied_derived(value: str, column: str, line_number: int):
    try:
        if column in {"revenue", "unit_price"}:
            number = Decimal(value.strip())
            if not number.is_finite():
                raise ValueError
            quantized = number.quantize(CENT)
            if number != quantized:
                raise ValueError
            return quantized
        if column in {"year", "month", "quarter", "day_of_week", "hour"}:
            number = Decimal(value.strip())
            if not number.is_finite() or number != number.to_integral_value():
                raise ValueError
            return int(number)
        if column == "is_weekend":
            normalized = value.strip().casefold()
            if normalized not in {"true", "false"}:
                raise ValueError
            return normalized == "true"
        return value
    except (InvalidOperation, ValueError, AttributeError):
        raise BatchValidationError(
            "INVALID_DERIVED_VALUE", "Derived input field is invalid.", rejected_rows=1,
            issues=[{"line": line_number, "column": column, "code": "INVALID_DERIVED_VALUE"}],
        ) from None


def validate_batch(path: str | Path) -> ValidatedBatch:
    """Read, canonicalize, validate, and derive a whole 11- or 22-column CSV batch."""
    started = time.perf_counter()
    input_path = Path(path).expanduser()
    if not input_path.is_absolute():
        input_path = Path.cwd() / input_path
    input_path = input_path.resolve()
    if not input_path.is_file():
        raise FileNotFoundError("Batch CSV not found.")
    digest = file_sha256(input_path)
    extraction_started = time.perf_counter()
    try:
        incoming = pd.read_csv(input_path, dtype=str, keep_default_na=False, encoding="utf-8-sig")
    except (UnicodeDecodeError, pd.errors.ParserError, OSError):
        raise BatchValidationError("CSV_READ_ERROR", "CSV cannot be read as a valid UTF-8 delimited file.") from None
    extraction_seconds = time.perf_counter() - extraction_started
    raw_count = len(incoming)
    if raw_count == 0:
        raise BatchValidationError("EMPTY_BATCH", "Batch must contain at least one row.")
    if incoming.columns.has_duplicates:
        raise BatchValidationError("DUPLICATE_COLUMNS", "Batch contains repeated column names.")
    supplied_columns = tuple(incoming.columns)
    if set(supplied_columns) == set(REQUIRED_COLUMNS) and len(supplied_columns) == len(REQUIRED_COLUMNS):
        input_format = "source_11"
        has_derived = False
        raw_base = incoming.loc[:, list(REQUIRED_COLUMNS)].copy(deep=True)
    elif supplied_columns == FEATURE_COLUMNS:
        input_format = "enriched_22"
        has_derived = True
        raw_base = incoming.loc[:, list(REQUIRED_COLUMNS)].copy(deep=True)
    else:
        raise BatchValidationError(
            "UNSUPPORTED_SCHEMA", "Expected the approved 11-column source schema or ordered 22-column enriched schema.",
            issues=[{"provided_columns": list(supplied_columns), "accepted_formats": ["source_11", "enriched_22"]}],
        )

    validation_started = time.perf_counter()
    try:
        source = load_transactions(raw_base)
        typed = standardize_data_types(source)
        # Ensure Python integer values in the cleaned contract consumed by DATA-03 functions.
        for column in INTEGER_COLUMNS:
            typed[column] = typed[column].map(int).astype("int64")
        normalized_text, text_changes = normalize_text(typed)
        cleaned, price_diagnostics = normalize_prices(normalized_text)
        for row_index, quantity in cleaned["transaction_qty"].items():
            if int(quantity) > MAX_INTEGER:
                raise BatchValidationError(
                    "NUMERIC_OVERFLOW", "transaction_qty exceeds PostgreSQL INTEGER capacity.", rejected_rows=1,
                    issues=[{"line": int(row_index) + 2, "column": "transaction_qty", "code": "INTEGER_OVERFLOW"}],
                )
        for row_index, price in cleaned["unit_price"].items():
            if price > MAX_PRICE:
                raise BatchValidationError(
                    "NUMERIC_OVERFLOW", "unit_price exceeds NUMERIC(10,2) capacity.", rejected_rows=1,
                    issues=[{"line": int(row_index) + 2, "column": "unit_price", "code": "NUMERIC_10_2_OVERFLOW"}],
                )
    except BatchValidationError:
        raise
    except (PreprocessingError, TypeError, ValueError, OverflowError):
        raise BatchValidationError(
            "INVALID_SOURCE_DATA", "One or more required source values failed strict preprocessing; details are redacted.",
            rejected_rows=raw_count,
        ) from None
    validation_seconds = time.perf_counter() - validation_started

    duplicate_started = time.perf_counter()
    groups: dict[int, list[tuple[int, tuple]]] = {}
    for position, (_, row) in enumerate(cleaned.iterrows()):
        groups.setdefault(int(row.transaction_id), []).append((position, _canonical_source_tuple(row)))
    conflicting_groups = [transaction_id for transaction_id, group in groups.items() if len({item[1] for item in group}) > 1]
    if conflicting_groups:
        raise BatchConflictError(
            "BATCH_ID_CONFLICT", "A transaction_id has different canonical source values within the batch.",
            rejected_rows=sum(len(groups[key]) for key in conflicting_groups),
            issues=[{"transaction_id": key, "code": "CONFLICTING_BATCH_ID"} for key in conflicting_groups[:20]],
        )
    duplicate_excess = sum(len(group) - 1 for group in groups.values())
    keep_positions = [group[0][0] for group in groups.values()]
    unique_cleaned = cleaned.iloc[keep_positions].copy().reset_index(drop=True)
    try:
        validate_integrity(unique_cleaned)
    except (PreprocessingError, TypeError, ValueError):
        raise BatchValidationError("INVALID_SOURCE_DATA", "Canonical source values failed integrity checks; details are redacted.", rejected_rows=raw_count) from None
    duplicate_seconds = time.perf_counter() - duplicate_started

    transform_started = time.perf_counter()
    enriched, feature_validation = engineer_features(unique_cleaned)
    records = canonical_enriched_records(enriched)
    revenue_total = sum((record[11] for record in records.values()), Decimal("0.00"))
    for transaction_id, record in records.items():
        if record[11] <= 0 or record[11] > MAX_REVENUE:
            raise BatchValidationError(
                "NUMERIC_OVERFLOW", "Generated transaction revenue exceeds NUMERIC(12,2) or is not positive.",
                rejected_rows=1, issues=[{"transaction_id": transaction_id, "column": "revenue", "code": "NUMERIC_12_2_OVERFLOW"}],
            )
    if has_derived:
        expected_by_id = records
        derived_columns = FEATURE_COLUMNS[len(REQUIRED_COLUMNS):]
        issues = []
        for row_position, (_, raw_row) in enumerate(incoming.iterrows()):
            transaction_id = int(Decimal(raw_row["transaction_id"]))
            expected_record = expected_by_id[transaction_id]
            for offset, column in enumerate(derived_columns, start=len(REQUIRED_COLUMNS)):
                supplied = _parse_supplied_derived(raw_row[column], column, row_position + 2)
                if supplied != expected_record[offset]:
                    issues.append({"line": row_position + 2, "column": column, "code": "DERIVED_VALUE_MISMATCH"})
                    break
            if len(issues) >= 20:
                break
        if issues:
            raise BatchValidationError("DERIVED_VALUE_MISMATCH", "Supplied derived attributes do not match recomputation.", rejected_rows=len(issues), issues=issues)
    transform_seconds = time.perf_counter() - transform_started

    diagnostics = {
        "raw_rows": raw_count,
        "valid_source_rows": raw_count,
        "within_batch_duplicate_excess_rows": duplicate_excess,
        "unique_transaction_ids": len(records),
        "candidate_quantity": sum(int(record[3]) for record in records.values()),
        "candidate_revenue": f"{revenue_total:.2f}",
        "candidate_product_ids": len({record[6] for record in records.values()}),
        "candidate_store_ids": len({record[4] for record in records.values()}),
        "candidate_dates": len({record[1] for record in records.values()}),
        "candidate_times": len({record[2] for record in records.values()}),
        "text_changes_by_column": text_changes,
        "price_diagnostics": {key: str(value) for key, value in price_diagnostics.items()},
        "feature_validation": feature_validation,
    }
    return ValidatedBatch(
        path=input_path, sha256=digest, input_format=input_format, raw_row_count=raw_count,
        within_batch_duplicate_excess=duplicate_excess, frame=unique_cleaned,
        enriched=enriched, records=records, duplicate_detection_seconds=duplicate_seconds,
        timings={"extraction": round(extraction_seconds, 6), "validation": round(validation_seconds, 6),
                 "transformation": round(transform_seconds, 6), "total_local": round(time.perf_counter() - started, 6)},
        diagnostics=diagnostics,
    )
