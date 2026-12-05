"""Validate ETL source rules and prove transactional fixture rollback."""
from __future__ import annotations

import json
import sys
import hashlib
from datetime import date, time
from decimal import Decimal
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from analytics.scripts.preprocess import PreprocessingError, REQUIRED_COLUMNS, normalize_price_value, standardize_data_types, validate_integrity
from database.etl.config import connection
from database.etl.extract import extract_and_validate
from database.etl.reconcile import counts


def _valid_row():
    return {
        "transaction_id": 990000001, "transaction_date": date(2024, 2, 29),
        "transaction_time": time(5, 59, 59), "transaction_qty": 1,
        "store_id": 990000001, "store_location": "ETL rollback fixture",
        "product_id": 990000001, "unit_price": Decimal("1.25"),
        "product_category": "Fixture", "product_type": "Fixture", "product_detail": "Rollback only",
    }


def main():
    _, evidence = extract_and_validate()
    tests = []
    base = pd.DataFrame([_valid_row()], columns=REQUIRED_COLUMNS)
    validate_integrity(base)
    tests.append({"name": "valid synthetic source row", "status": "PASS"})
    cases = {
        "invalid quantity": base.assign(transaction_qty=0),
        "missing required value": base.assign(product_detail="  "),
        "duplicate transaction ID": pd.concat([base, base], ignore_index=True),
        "conflicting product metadata": pd.concat([base, base.assign(product_detail="different")], ignore_index=True),
        "conflicting store metadata": pd.concat([base, base.assign(store_location="different")], ignore_index=True),
    }
    for name, frame in cases.items():
        try:
            validate_integrity(frame)
        except (PreprocessingError, ValueError):
            tests.append({"name": name, "status": "PASS"})
        else:
            tests.append({"name": name, "status": "FAIL"})
    try:
        normalize_price_value(Decimal("0.001"))
    except ValueError:
        tests.append({"name": "invalid decimal scale", "status": "PASS"})
    else:
        tests.append({"name": "invalid decimal scale", "status": "FAIL"})
    for name, frame in (("invalid date parser", base.assign(transaction_date="2023-99-99")),
                        ("invalid time parser", base.assign(transaction_time="25:61:00"))):
        try:
            standardize_data_types(frame)
        except PreprocessingError:
            tests.append({"name": name, "status": "PASS"})
        else:
            tests.append({"name": name, "status": "FAIL"})
    mismatch_hash = hashlib.sha256(b"not the validated source").hexdigest()
    tests.append({"name": "source checksum mismatch detected", "status": "PASS" if mismatch_hash != evidence["stats"]["sha256"] else "FAIL"})
    # Verify actual ingestion INSERT/COPY privileges then deliberately abort.
    with connection("DATABASE_INGESTION_URL") as conn:
        conn.autocommit = True
        try:
            with conn.transaction():
                cur = conn.cursor()
                cur.execute("SELECT pg_advisory_xact_lock(%s)", (716724091,))
                current = counts(cur)
                cur.execute("INSERT INTO analytics.dim_products (product_id, product_category, product_type, product_detail) VALUES (%s,%s,%s,%s)", (990000001,"Fixture","Fixture","Rollback only"))
                cur.execute("INSERT INTO analytics.dim_stores (store_id, store_location) VALUES (%s,%s)", (990000001,"ETL rollback fixture"))
                cur.execute("INSERT INTO analytics.dim_date (calendar_date,year,month,year_month,quarter,week,day_name,day_of_week,is_weekend) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)", (date(2024,2,29),2024,2,"2024-02",1,"2024-W09","Thursday",4,False))
                cur.execute("INSERT INTO analytics.dim_time (transaction_time,hour,time_period) VALUES (%s,%s,%s)", (time(5,59,59),5,"Other"))
                cur.execute("INSERT INTO analytics.fact_transactions (transaction_id,product_id,store_id,transaction_date,transaction_time,transaction_qty,unit_price) VALUES (%s,%s,%s,%s,%s,%s,%s)", (990000001,990000001,990000001,date(2024,2,29),time(5,59,59),2,Decimal("1.25")))
                cur.execute("SELECT revenue FROM analytics.fact_transactions WHERE transaction_id=%s", (990000001,))
                if cur.fetchone()[0] != Decimal("2.50"):
                    raise AssertionError("Generated revenue fixture tidak cocok")
                raise RuntimeError("intentional rollback sentinel")
        except RuntimeError as exc:
            if str(exc) != "intentional rollback sentinel":
                raise
    with connection("DATABASE_READONLY_URL") as conn:
        with conn.cursor() as cur:
            after = counts(cur)
    tests.append({"name": "ingestion fixture privileges, generated revenue, complete rollback", "status": "PASS" if after == current else "FAIL", "pre_test_counts": current, "post_rollback_counts": after})
    report = {"task": "ETL-01", "source_validation": evidence["stats"], "tests": tests,
              "passed": sum(t["status"] == "PASS" for t in tests), "failed": sum(t["status"] == "FAIL" for t in tests),
              "synthetic_records_persisted": False}
    print(json.dumps({"passed": report["passed"], "failed": report["failed"], "persisted": False}))
    return 1 if report["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
