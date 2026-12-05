"""Project-relative ETL configuration and secure connection helpers."""
from __future__ import annotations

import os
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "data/processed/coffee_shop_sales_cleaned.csv"
ENV_FILE = ROOT / "database/.env.local"
CA_FILE = ROOT / "database/certs/prod-ca-2021.crt"
EXPECTED_SOURCE_SHA256 = "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938"


def connection(variable: str) -> psycopg.Connection:
    """Open a project connection using verify-full and the trusted project CA."""
    load_dotenv(ENV_FILE, override=False)
    dsn = os.getenv(variable)
    if not dsn:
        raise RuntimeError(f"{variable} belum dikonfigurasi")
    options = conninfo_to_dict(dsn)
    if options.get("sslmode") not in (None, "verify-full"):
        raise RuntimeError(f"{variable} wajib menggunakan sslmode=verify-full")
    ca_value = os.getenv("DATABASE_SSLROOTCERT") or options.get("sslrootcert")
    if not ca_value:
        raise RuntimeError("Konfigurasi CA TLS tidak tersedia")
    ca_path = Path(ca_value)
    if not ca_path.is_absolute():
        ca_path = ROOT / ca_path
    if not ca_path.is_file() or ca_path.stat().st_size == 0:
        raise RuntimeError("File CA TLS tidak tersedia atau kosong")
    options["sslrootcert"] = str(ca_path.resolve())
    options["sslmode"] = "verify-full"
    options["connect_timeout"] = "15"
    return psycopg.connect(**options)
