"""Reusable, non-destructive preprocessing for Maven Roasters transaction batches.

The module validates schema and values without imposing the historical baseline's
row count, date range, product list, or store list. It never drops records or
modifies the caller's DataFrame in place.
"""

from __future__ import annotations

from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

import math
import pandas as pd


REQUIRED_COLUMNS = (
    "transaction_id",
    "transaction_date",
    "transaction_time",
    "transaction_qty",
    "store_id",
    "store_location",
    "product_id",
    "unit_price",
    "product_category",
    "product_type",
    "product_detail",
)
TEXT_COLUMNS = ("store_location", "product_category", "product_type", "product_detail")
INTEGER_COLUMNS = ("transaction_id", "transaction_qty", "store_id", "product_id")
CENT = Decimal("0.01")
PRICE_RESIDUAL_TOLERANCE = Decimal("1e-12")
INT64_MIN = -(2**63)
INT64_MAX = 2**63 - 1


class PreprocessingError(ValueError):
    """Raised when a batch violates schema or transaction integrity rules."""

    def __init__(self, issues: list[str]):
        self.issues = issues
        super().__init__("Preprocessing rejected input: " + "; ".join(issues))


def validate_schema(frame: pd.DataFrame) -> None:
    """Require the exact source schema, allowing any incoming column order."""
    if not isinstance(frame, pd.DataFrame):
        raise TypeError("Input harus berupa pandas.DataFrame.")
    if frame.columns.has_duplicates:
        duplicates = frame.columns[frame.columns.duplicated()].tolist()
        raise PreprocessingError([f"Nama kolom duplikat: {duplicates}"])

    missing = [column for column in REQUIRED_COLUMNS if column not in frame.columns]
    unexpected = [column for column in frame.columns if column not in REQUIRED_COLUMNS]
    issues = []
    if missing:
        issues.append(f"Kolom wajib tidak tersedia: {missing}")
    if unexpected:
        issues.append(f"Kolom di luar skema transaksi: {unexpected}")
    if issues:
        raise PreprocessingError(issues)


def load_transactions(source: pd.DataFrame | str | Path, sheet_name: str = "Transactions") -> pd.DataFrame:
    """Load a DataFrame, Excel worksheet, or CSV without changing the source."""
    if isinstance(source, pd.DataFrame):
        frame = source.copy(deep=True)
    else:
        path = Path(source)
        if not path.is_file():
            raise FileNotFoundError(f"Input tidak ditemukan: {path}")
        suffix = path.suffix.lower()
        if suffix in {".xlsx", ".xlsm"}:
            frame = pd.read_excel(path, sheet_name=sheet_name, engine="openpyxl")
        elif suffix == ".csv":
            frame = pd.read_csv(path, dtype=str, keep_default_na=False, encoding="utf-8-sig")
        else:
            raise ValueError(f"Format input tidak didukung: {suffix}. Gunakan Excel atau CSV.")
    validate_schema(frame)
    return frame.copy(deep=True)


def _is_missing(value: Any) -> bool:
    try:
        result = pd.isna(value)
        return bool(result) if not hasattr(result, "__len__") else False
    except (TypeError, ValueError):
        return False


def _decimal_value(value: Any, field: str, row_label: Any) -> Decimal:
    if _is_missing(value) or isinstance(value, bool):
        raise ValueError(f"{field} missing/boolean at row {row_label!r}")
    try:
        result = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError(f"{field} is not numeric at row {row_label!r}: {value!r}") from None
    if not result.is_finite():
        raise ValueError(f"{field} must be finite at row {row_label!r}: {value!r}")
    return result


def _parse_positive_integer(value: Any, field: str, row_label: Any) -> int:
    number = _decimal_value(value, field, row_label)
    if number != number.to_integral_value():
        raise ValueError(f"{field} must be an integer at row {row_label!r}: {value!r}")
    integer = int(number)
    if integer <= 0:
        raise ValueError(f"{field} must be positive at row {row_label!r}: {value!r}")
    if not INT64_MIN <= integer <= INT64_MAX:
        raise ValueError(f"{field} outside signed 64-bit range at row {row_label!r}")
    return integer


def _parse_date(value: Any, row_label: Any) -> date:
    if _is_missing(value) or isinstance(value, bool):
        raise ValueError(f"transaction_date missing/invalid at row {row_label!r}")
    if isinstance(value, datetime):
        if value.time() != time(0, 0):
            raise ValueError(f"transaction_date contains a non-midnight time at row {row_label!r}")
        return value.date()
    if isinstance(value, date):
        return value
    if not isinstance(value, str):
        raise ValueError(f"transaction_date must be date or ISO text at row {row_label!r}: {value!r}")
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        raise ValueError(f"transaction_date is not ISO-compatible at row {row_label!r}: {value!r}") from None
    if parsed.time() != time(0, 0):
        raise ValueError(f"transaction_date contains a non-midnight time at row {row_label!r}")
    return parsed.date()


def _parse_time(value: Any, row_label: Any) -> time:
    if _is_missing(value) or isinstance(value, bool):
        raise ValueError(f"transaction_time missing/invalid at row {row_label!r}")
    if isinstance(value, datetime):
        parsed = value.time()
    elif isinstance(value, time):
        parsed = value
    elif isinstance(value, str):
        text = value.strip()
        try:
            parsed = time.fromisoformat(text)
        except ValueError:
            raise ValueError(f"transaction_time is not a valid time at row {row_label!r}: {value!r}") from None
    else:
        raise ValueError(f"transaction_time must be time or ISO text at row {row_label!r}: {value!r}")
    if parsed.microsecond != 0:
        raise ValueError(f"transaction_time has sub-second precision at row {row_label!r}")
    if parsed.tzinfo is not None:
        raise ValueError(f"transaction_time must be local wall time without timezone at row {row_label!r}")
    return time(parsed.hour, parsed.minute, parsed.second)


def standardize_data_types(frame: pd.DataFrame) -> pd.DataFrame:
    """Strictly parse IDs, dates, times, quantities, and text semantic types."""
    validate_schema(frame)
    result = frame.loc[:, list(REQUIRED_COLUMNS)].copy(deep=True)
    issues: list[str] = []

    parsers = {
        "transaction_id": _parse_positive_integer,
        "transaction_qty": _parse_positive_integer,
        "store_id": _parse_positive_integer,
        "product_id": _parse_positive_integer,
    }
    for column, parser in parsers.items():
        parsed_values = []
        for row_label, value in result[column].items():
            try:
                parsed_values.append(parser(value, column, row_label))
            except ValueError as error:
                if len(issues) < 20:
                    issues.append(str(error))
                parsed_values.append(None)
        if not issues:
            try:
                result[column] = pd.Series(parsed_values, index=result.index, dtype="int64")
            except (OverflowError, TypeError, ValueError) as error:
                issues.append(f"Tidak dapat menyimpan {column} sebagai integer: {error}")

    for column, parser in (("transaction_date", _parse_date), ("transaction_time", _parse_time)):
        parsed_values = []
        for row_label, value in result[column].items():
            try:
                parsed_values.append(parser(value, row_label))
            except ValueError as error:
                if len(issues) < 20:
                    issues.append(str(error))
                parsed_values.append(None)
        if not any(issue.startswith(f"{column} ") for issue in issues):
            result[column] = pd.Series(parsed_values, index=result.index, dtype="object")

    for column in TEXT_COLUMNS:
        non_text = [
            (row_label, value)
            for row_label, value in result[column].items()
            if not _is_missing(value) and not isinstance(value, str)
        ]
        if non_text:
            sample = non_text[:5]
            issues.append(f"{column} harus berupa teks; contoh nilai tidak valid: {sample}")

    if issues:
        raise PreprocessingError(issues)
    return result


def normalize_text(frame: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, int]]:
    """Trim leading/trailing whitespace on semantic text fields; report changed rows."""
    validate_schema(frame)
    result = frame.copy(deep=True)
    changed: dict[str, int] = {}
    issues = []
    for column in TEXT_COLUMNS:
        invalid = [
            (row_label, value)
            for row_label, value in result[column].items()
            if not _is_missing(value) and not isinstance(value, str)
        ]
        if invalid:
            issues.append(f"{column} harus berupa teks; contoh: {invalid[:5]}")
            continue
        before = result[column]
        normalized = before.map(lambda value: value.strip() if isinstance(value, str) else value)
        changed[column] = int((before.fillna("<NA>") != normalized.fillna("<NA>")).sum())
        result[column] = normalized
    if issues:
        raise PreprocessingError(issues)
    return result, changed


def normalize_price_value(value: Any, row_label: Any = None) -> tuple[Decimal, Decimal]:
    """Return cents-quantized price and exact binary/decimal residual.

    Floats are compared using Decimal.from_float against the semantic decimal
    rounded to cents. Residuals <= 1e-12 are representation noise; larger
    residuals are rejected instead of silently rounded. ROUND_HALF_UP is used
    for valid values with only tolerated representation noise.
    """
    semantic_value = _decimal_value(value, "unit_price", row_label)
    if semantic_value <= 0:
        raise ValueError(f"unit_price must be positive at row {row_label!r}: {value!r}")
    try:
        normalized = semantic_value.quantize(CENT, rounding=ROUND_HALF_UP)
        exact_input = Decimal.from_float(float(value)) if isinstance(value, float) else semantic_value
        residual = abs(exact_input - normalized)
    except (InvalidOperation, OverflowError, ValueError):
        raise ValueError(f"unit_price cannot be normalized at row {row_label!r}: {value!r}") from None
    if residual > PRICE_RESIDUAL_TOLERANCE:
        raise ValueError(
            f"unit_price has material precision beyond two decimals at row {row_label!r}: "
            f"{value!r} (residual={residual})"
        )
    return normalized, residual


def normalize_prices(frame: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Normalize unit_price to Decimal cents and report float residues."""
    validate_schema(frame)
    result = frame.copy(deep=True)
    normalized_values: list[Decimal] = []
    residuals: list[Decimal] = []
    issues: list[str] = []
    for row_label, value in result["unit_price"].items():
        try:
            normalized, residual = normalize_price_value(value, row_label)
            normalized_values.append(normalized)
            residuals.append(residual)
        except ValueError as error:
            if len(issues) < 20:
                issues.append(str(error))
            normalized_values.append(Decimal("0.00"))
    if issues:
        raise PreprocessingError(issues)
    result["unit_price"] = pd.Series(normalized_values, index=result.index, dtype="object")
    diagnostics = {
        "records_standardized": len(result),
        "binary_float_residual_records": sum(residual > 0 for residual in residuals),
        "material_precision_anomaly_records": sum(
            residual > PRICE_RESIDUAL_TOLERANCE for residual in residuals
        ),
        "maximum_absolute_residual": max(residuals, default=Decimal("0")),
        "tolerance": PRICE_RESIDUAL_TOLERANCE,
        "rounding_rule": "Decimal.quantize(0.01, rounding=ROUND_HALF_UP)",
    }
    return result, diagnostics


def validate_integrity(frame: pd.DataFrame) -> dict[str, Any]:
    """Validate required values, primary-key uniqueness, positive measures, and mappings."""
    validate_schema(frame)
    issues: list[str] = []
    missing_by_column = {}
    for column in REQUIRED_COLUMNS:
        missing = frame[column].map(_is_missing)
        if column in TEXT_COLUMNS:
            missing |= frame[column].map(lambda value: isinstance(value, str) and value.strip() == "")
        count = int(missing.sum())
        missing_by_column[column] = count
        if count:
            issues.append(f"{column}: {count} required values missing/empty")

    if frame["transaction_id"].duplicated().any():
        issues.append(f"transaction_id has {int(frame['transaction_id'].duplicated().sum())} duplicate excess rows")
    for column in ("transaction_id", "store_id", "product_id", "transaction_qty"):
        values = pd.to_numeric(frame[column], errors="coerce")
        if values.isna().any() or values.le(0).any() or not values.map(lambda value: float(value).is_integer()).all():
            issues.append(f"{column} must contain positive integers")
    if frame["unit_price"].map(lambda value: not isinstance(value, Decimal) or value <= 0).any():
        issues.append("unit_price must contain positive Decimal values")

    store_conflicts = frame.groupby("store_id", dropna=False)["store_location"].nunique(dropna=False)
    store_conflicts = store_conflicts[store_conflicts > 1]
    if len(store_conflicts):
        issues.append(f"store_id maps to multiple store_location values: {store_conflicts.index.tolist()[:10]}")
    product_attributes = ["product_category", "product_type", "product_detail"]
    product_conflicts = frame.groupby("product_id", dropna=False)[product_attributes].nunique(dropna=False)
    conflict_mask = product_conflicts.gt(1).any(axis=1)
    if conflict_mask.any():
        issues.append(f"product_id maps to conflicting metadata: {product_conflicts.index[conflict_mask].tolist()[:10]}")

    if issues:
        raise PreprocessingError(issues)
    return {
        "rows": len(frame),
        "unique_transaction_ids": int(frame["transaction_id"].nunique()),
        "missing_by_column": missing_by_column,
        "store_mapping_conflicts": int(len(store_conflicts)),
        "product_metadata_conflicts": int(conflict_mask.sum()),
        "all_checks_passed": True,
    }


def _raw_price_diagnostics(frame: pd.DataFrame) -> dict[str, Any]:
    residuals = []
    for row_label, value in frame["unit_price"].items():
        semantic_value = _decimal_value(value, "unit_price", row_label)
        rounded = semantic_value.quantize(CENT, rounding=ROUND_HALF_UP)
        exact_input = Decimal.from_float(float(value)) if isinstance(value, float) else semantic_value
        residuals.append(abs(exact_input - rounded))
    return {
        "binary_float_residual_records": sum(value > 0 for value in residuals),
        "material_precision_anomaly_records": sum(value > PRICE_RESIDUAL_TOLERANCE for value in residuals),
        "maximum_absolute_residual": max(residuals, default=Decimal("0")),
    }


def preprocess_transactions(
    source: pd.DataFrame | str | Path,
    sheet_name: str = "Transactions",
) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, Any]]:
    """Run the full cleaning pipeline and return cleaned rows, summary, diagnostics.

    No records are dropped or deduplicated. Any invalid required field, duplicate
    ID, material price precision anomaly, or inconsistent key mapping rejects
    the entire input with PreprocessingError.
    """
    raw = load_transactions(source, sheet_name=sheet_name)
    row_count_before = len(raw)
    raw_dtypes = raw.dtypes.astype(str).to_dict()
    before_non_id_duplicates = int(raw.duplicated(subset=[c for c in raw.columns if c != "transaction_id"]).sum())
    before_price_diagnostics = _raw_price_diagnostics(raw)

    standardized = standardize_data_types(raw)
    text_normalized, text_changes = normalize_text(standardized)
    cleaned, price_diagnostics = normalize_prices(text_normalized)
    integrity = validate_integrity(cleaned)
    after_non_id_duplicates = int(
        cleaned.duplicated(subset=[column for column in cleaned.columns if column != "transaction_id"]).sum()
    )

    summary_rows = [{
        "cleaning_operation": "Validate source schema",
        "target_attribute": ", ".join(REQUIRED_COLUMNS),
        "affected_records": 0,
        "before_condition": f"{len(raw.columns)} columns; required source schema present",
        "after_condition": f"{len(cleaned.columns)} canonical columns; order standardized",
        "treatment_applied": "Require the exact 11 source fields; reorder only in the returned copy.",
        "validation_status": "PASS",
    }]
    for column in INTEGER_COLUMNS:
        summary_rows.append({
            "cleaning_operation": "Standardize integer type",
            "target_attribute": column,
            "affected_records": len(cleaned),
            "before_condition": raw_dtypes[column],
            "after_condition": str(cleaned[column].dtype),
            "treatment_applied": "Strict positive-integer parsing; invalid or fractional values reject the batch.",
            "validation_status": "PASS",
        })
    for column, target in (("transaction_date", "date"), ("transaction_time", "time HH:MM:SS")):
        summary_rows.append({
            "cleaning_operation": "Standardize temporal type",
            "target_attribute": column,
            "affected_records": len(cleaned),
            "before_condition": raw_dtypes[column],
            "after_condition": target,
            "treatment_applied": "Strict parse; invalid values reject the batch; seconds are preserved.",
            "validation_status": "PASS",
        })
    for column in TEXT_COLUMNS:
        summary_rows.append({
            "cleaning_operation": "Trim text whitespace",
            "target_attribute": column,
            "affected_records": text_changes[column],
            "before_condition": f"{text_changes[column]} row values have leading/trailing whitespace",
            "after_condition": "No leading/trailing whitespace; empty values are rejected by integrity validation",
            "treatment_applied": "Apply str.strip() to a copy; preserve capitalization and labels.",
            "validation_status": "PASS",
        })
    summary_rows.extend([
        {
            "cleaning_operation": "Normalize unit price to cents",
            "target_attribute": "unit_price",
            "affected_records": before_price_diagnostics["binary_float_residual_records"],
            "before_condition": (
                f"{before_price_diagnostics['binary_float_residual_records']} binary residuals; "
                f"{before_price_diagnostics['material_precision_anomaly_records']} above tolerance"
            ),
            "after_condition": (
                f"{len(cleaned)} Decimal values at two places; "
                f"{price_diagnostics['material_precision_anomaly_records']} material anomalies; "
                "0 material value changes"
            ),
            "treatment_applied": (
                f"{price_diagnostics['rounding_rule']}; tolerance {PRICE_RESIDUAL_TOLERANCE}; "
                "preserve every per-transaction price"
            ),
            "validation_status": "PASS",
        },
        {
            "cleaning_operation": "Preserve identity and valid duplicate-attribute transactions",
            "target_attribute": "transaction_id / all source attributes",
            "affected_records": 0,
            "before_condition": f"{row_count_before} records; {before_non_id_duplicates} excess non-ID duplicate rows",
            "after_condition": (
                f"{len(cleaned)} records; all IDs retained; no ID duplicates; "
                f"{after_non_id_duplicates} excess non-ID duplicate rows"
            ),
            "treatment_applied": "Do not deduplicate or renumber; integrity checks reject duplicate transaction IDs.",
            "validation_status": "PASS",
        },
        {
            "cleaning_operation": "Validate transaction integrity",
            "target_attribute": "keys, quantity, price, store/product mappings",
            "affected_records": 0,
            "before_condition": "Validated after type/text/price standardization",
            "after_condition": "Required values, keys, positivity, uniqueness, and mappings valid",
            "treatment_applied": "Reject the batch on any integrity issue; do not drop invalid rows.",
            "validation_status": "PASS",
        },
    ])
    summary = pd.DataFrame(summary_rows)
    diagnostics = {
        "row_count_before": row_count_before,
        "row_count_after": len(cleaned),
        "text_changes_by_column": text_changes,
        "price_before": before_price_diagnostics,
        "price_after": price_diagnostics,
        "non_id_duplicate_excess_rows_preserved": before_non_id_duplicates,
        "non_id_duplicate_excess_rows_after_cleaning": after_non_id_duplicates,
        "integrity": integrity,
    }
    return cleaned, summary, diagnostics


DERIVED_COLUMNS = (
    "revenue",
    "year",
    "month",
    "year_month",
    "quarter",
    "week",
    "day_name",
    "day_of_week",
    "is_weekend",
    "hour",
    "time_period",
)
FEATURE_COLUMNS = REQUIRED_COLUMNS + DERIVED_COLUMNS
DAY_NAMES_ENGLISH = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def _require_clean_schema(frame: pd.DataFrame) -> None:
    """Check that feature functions receive the cleaned 11-column contract."""
    validate_schema(frame)
    if frame.empty:
        raise PreprocessingError(["Feature engineering requires at least one transaction row."])


def _as_clean_date(value: Any, row_label: Any) -> date:
    """Require a date produced by DATA-02; do not duplicate its parsing rules."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    raise ValueError(f"transaction_date must be a cleaned date at row {row_label!r}: {value!r}")


def _as_clean_time(value: Any, row_label: Any) -> time:
    """Require a cleaned local time with whole-second precision."""
    if isinstance(value, datetime):
        value = value.time()
    if not isinstance(value, time) or value.microsecond != 0 or value.tzinfo is not None:
        raise ValueError(f"transaction_time must be a cleaned local time at row {row_label!r}: {value!r}")
    return time(value.hour, value.minute, value.second)


def classify_time_period(value: time) -> str:
    """Map PRD time bands; Other equals PRD Outside initial time bands."""
    parsed = _as_clean_time(value, "<value>")
    if time(6, 0, 0) <= parsed <= time(11, 59, 59):
        return "Morning"
    if time(12, 0, 0) <= parsed <= time(16, 59, 59):
        return "Afternoon"
    if time(17, 0, 0) <= parsed <= time(20, 59, 59):
        return "Evening"
    return "Other"


def generate_financial_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Return a copy with Decimal revenue computed per transaction row."""
    _require_clean_schema(frame)
    result = frame.copy(deep=True)
    revenues: list[Decimal] = []
    issues: list[str] = []
    for row_label, quantity, unit_price in zip(result.index, result["transaction_qty"], result["unit_price"]):
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity <= 0:
            issues.append(f"transaction_qty must be a positive cleaned integer at row {row_label!r}")
            revenues.append(Decimal("0.00"))
            continue
        if not isinstance(unit_price, Decimal) or unit_price <= 0 or unit_price.as_tuple().exponent != -2:
            issues.append(f"unit_price must be a positive two-decimal Decimal at row {row_label!r}")
            revenues.append(Decimal("0.00"))
            continue
        revenues.append((Decimal(quantity) * unit_price).quantize(CENT, rounding=ROUND_HALF_UP))
    if issues:
        raise PreprocessingError(issues[:20])
    result["revenue"] = pd.Series(revenues, index=result.index, dtype="object")
    return result


def generate_calendar_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Return a copy with deterministic calendar and ISO week-year features."""
    _require_clean_schema(frame)
    result = frame.copy(deep=True)
    years: list[int] = []
    months: list[int] = []
    year_months: list[str] = []
    quarters: list[int] = []
    iso_weeks: list[str] = []
    day_names: list[str] = []
    weekdays: list[int] = []
    weekends: list[bool] = []
    issues: list[str] = []
    for row_label, value in result["transaction_date"].items():
        try:
            parsed = _as_clean_date(value, row_label)
        except ValueError as error:
            if len(issues) < 20:
                issues.append(str(error))
            parsed = date(1, 1, 1)
        iso = parsed.isocalendar()
        years.append(parsed.year)
        months.append(parsed.month)
        year_months.append(f"{parsed.year:04d}-{parsed.month:02d}")
        quarters.append((parsed.month - 1) // 3 + 1)
        iso_weeks.append(f"{iso.year:04d}-W{iso.week:02d}")
        day_names.append(DAY_NAMES_ENGLISH[parsed.weekday()])
        weekdays.append(parsed.isoweekday())
        weekends.append(parsed.isoweekday() >= 6)
    if issues:
        raise PreprocessingError(issues)
    result["year"] = pd.Series(years, index=result.index, dtype="int64")
    result["month"] = pd.Series(months, index=result.index, dtype="int64")
    result["year_month"] = pd.Series(year_months, index=result.index, dtype="object")
    result["quarter"] = pd.Series(quarters, index=result.index, dtype="int64")
    result["week"] = pd.Series(iso_weeks, index=result.index, dtype="object")
    result["day_name"] = pd.Series(day_names, index=result.index, dtype="object")
    result["day_of_week"] = pd.Series(weekdays, index=result.index, dtype="int64")
    result["is_weekend"] = pd.Series(weekends, index=result.index, dtype="bool")
    return result


def generate_operational_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Return a copy with hour and PRD time-period labels; preserve source time."""
    _require_clean_schema(frame)
    result = frame.copy(deep=True)
    hours: list[int] = []
    periods: list[str] = []
    issues: list[str] = []
    for row_label, value in result["transaction_time"].items():
        try:
            parsed = _as_clean_time(value, row_label)
        except ValueError as error:
            if len(issues) < 20:
                issues.append(str(error))
            parsed = time(0, 0, 0)
        hours.append(parsed.hour)
        periods.append(classify_time_period(parsed))
    if issues:
        raise PreprocessingError(issues)
    result["hour"] = pd.Series(hours, index=result.index, dtype="int64")
    result["time_period"] = pd.Series(periods, index=result.index, dtype="object")
    return result


def validate_features(
    enriched: pd.DataFrame,
    original: pd.DataFrame | None = None,
) -> dict[str, Any]:
    """Validate the exact 22-column output and every derived value."""
    if not isinstance(enriched, pd.DataFrame):
        raise TypeError("Feature output harus berupa pandas.DataFrame.")
    if tuple(enriched.columns) != FEATURE_COLUMNS:
        raise PreprocessingError([
            f"Expected ordered 22-column output; received {len(enriched.columns)} columns."
        ])
    issues: list[str] = []
    if enriched.empty:
        issues.append("Feature output tidak memiliki baris.")
    if enriched.isna().any().any():
        issues.append("Feature output mengandung null/NaN.")
    if enriched["transaction_id"].duplicated().any():
        issues.append("transaction_id tidak unik pada feature output.")

    for row_label, row in enriched.iterrows():
        try:
            transaction_date = _as_clean_date(row["transaction_date"], row_label)
            transaction_time = _as_clean_time(row["transaction_time"], row_label)
            expected_revenue = (Decimal(int(row["transaction_qty"])) * row["unit_price"]).quantize(
                CENT, rounding=ROUND_HALF_UP
            )
            iso = transaction_date.isocalendar()
            expected_calendar = (
                transaction_date.year,
                transaction_date.month,
                f"{transaction_date.year:04d}-{transaction_date.month:02d}",
                (transaction_date.month - 1) // 3 + 1,
                f"{iso.year:04d}-W{iso.week:02d}",
                DAY_NAMES_ENGLISH[transaction_date.weekday()],
                transaction_date.isoweekday(),
                transaction_date.isoweekday() >= 6,
            )
            actual_calendar = tuple(row[column] for column in (
                "year", "month", "year_month", "quarter", "week", "day_name", "day_of_week", "is_weekend"
            ))
            if (
                not isinstance(row["revenue"], Decimal)
                or row["revenue"].as_tuple().exponent != -2
                or row["revenue"] != expected_revenue
            ):
                issues.append(f"revenue mismatch at row {row_label!r}")
            if actual_calendar != expected_calendar:
                issues.append(f"calendar feature mismatch at row {row_label!r}")
            if row["hour"] != transaction_time.hour:
                issues.append(f"hour mismatch at row {row_label!r}")
            if row["time_period"] != classify_time_period(transaction_time):
                issues.append(f"time_period mismatch at row {row_label!r}")
        except (ValueError, TypeError, InvalidOperation) as error:
            issues.append(f"Feature validation error at row {row_label!r}: {error}")
        if len(issues) >= 20:
            break

    if original is not None:
        validate_schema(original)
        try:
            pd.testing.assert_frame_equal(
                enriched.loc[:, list(REQUIRED_COLUMNS)],
                original.loc[:, list(REQUIRED_COLUMNS)],
                check_dtype=True,
                check_like=False,
            )
        except AssertionError as error:
            issues.append(f"Original attributes changed: {error}")

    if issues:
        raise PreprocessingError(issues[:20])
    return {
        "rows": len(enriched),
        "columns": len(enriched.columns),
        "transaction_id_unique": bool(enriched["transaction_id"].is_unique),
        "missing_values": int(enriched.isna().to_numpy().sum()),
        "time_period_distribution": {
            str(key): int(value) for key, value in enriched["time_period"].value_counts().items()
        },
        "year_distribution": {str(key): int(value) for key, value in enriched["year"].value_counts().sort_index().items()},
        "all_checks_passed": True,
    }


def engineer_features(frame: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Run reusable financial, calendar, and operational transformations.

    The input must already satisfy the DATA-02 cleaned DataFrame contract.
    All transformations return copies and preserve source rows and identifiers.
    """
    _require_clean_schema(frame)
    validate_integrity(frame)
    base = frame.loc[:, list(REQUIRED_COLUMNS)].copy(deep=True)
    financial = generate_financial_features(base)[["revenue"]]
    calendar = generate_calendar_features(base)[[
        "year", "month", "year_month", "quarter", "week", "day_name", "day_of_week", "is_weekend"
    ]]
    operational = generate_operational_features(base)[["hour", "time_period"]]
    # Keep the specified output order: 11 original attributes, then 11 features.
    enriched = pd.concat([base, financial, calendar, operational], axis=1)
    validation = validate_features(enriched, original=frame)
    return enriched, validation
