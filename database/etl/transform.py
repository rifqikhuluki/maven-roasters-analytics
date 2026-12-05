"""Build typed database-bound dimension and fact rows."""
from __future__ import annotations

from datetime import date, time
from decimal import Decimal


def rows_from_frame(frame):
    products = frame[["product_id", "product_category", "product_type", "product_detail"]].drop_duplicates()
    stores = frame[["store_id", "store_location"]].drop_duplicates()
    dates = frame[["transaction_date", "year", "month", "year_month", "quarter", "week",
                   "day_name", "day_of_week", "is_weekend"]].drop_duplicates()
    times = frame[["transaction_time", "hour", "time_period"]].drop_duplicates()
    product_rows = [(int(r.product_id), r.product_category, r.product_type, r.product_detail) for r in products.itertuples()]
    store_rows = [(int(r.store_id), r.store_location) for r in stores.itertuples()]
    date_rows = [(r.transaction_date, int(r.year), int(r.month), r.year_month, int(r.quarter),
                  r.week, r.day_name, int(r.day_of_week), bool(r.is_weekend)) for r in dates.itertuples()]
    time_rows = [(r.transaction_time, int(r.hour), r.time_period) for r in times.itertuples()]
    fact_rows = [(int(r.transaction_id), int(r.product_id), int(r.store_id), r.transaction_date,
                  r.transaction_time, int(r.transaction_qty), Decimal(r.unit_price)) for r in frame.itertuples()]
    return product_rows, store_rows, date_rows, time_rows, fact_rows
