"""Provision the approved application roles and local connection credentials.

This is an explicit, one-time mutating command. It refuses unexpected existing
roles or non-empty application URLs and never changes the administrator URL.
Secrets are generated with ``secrets`` and are never printed or reported.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import ssl
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit, urlunsplit

import psycopg
from dotenv import dotenv_values, load_dotenv
from psycopg import ClientCursor, sql
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[2]
ENV_PATH = ROOT / "database/.env.local"
CA_PATH = ROOT / "database/certs/prod-ca-2021.crt"
CONNECTION_REPORT = ROOT / "outputs/statistics/supabase_connection_validation.json"
RUNTIME_REPORT = ROOT / "outputs/statistics/database_runtime_validation.json"
DATA_REPORT = ROOT / "outputs/statistics/final_data_validation.json"
ROLE_SCRIPT = ROOT / "database/roles.sql"
ROLE_NAMES = ("maven_ingestion", "maven_dashboard_reader", "maven_ingestion_login", "maven_dashboard_login")
EXPECTED_RELATIONS = {"dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions", "v_transactions_enriched"}
SOURCE_FILES = {
    "raw_workbook": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "cleaned_intermediate": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "enriched_intermediate": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
    "final_dataset": ROOT / "data/processed/coffee_shop_sales_cleaned.csv",
}


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_hashes() -> dict[str, str]:
    return {name: sha(path) for name, path in SOURCE_FILES.items()}


def redact_error(exc: BaseException) -> dict[str, str | None]:
    diag = getattr(exc, "diag", None)
    return {
        "exception_type": type(exc).__name__,
        "sqlstate": getattr(exc, "sqlstate", None),
        "message": "Provisioning failed; details were suppressed to protect connection and role credentials.",
    }


def read_environment() -> tuple[dict[str, str | None], dict[str, str]]:
    if not ENV_PATH.is_file():
        raise RuntimeError("database/.env.local is missing")
    values = {k: v for k, v in dotenv_values(ENV_PATH).items()}
    admin_url = values.get("DATABASE_ADMIN_URL")
    if not admin_url:
        raise RuntimeError("DATABASE_ADMIN_URL is empty")
    app_values = (values.get("DATABASE_INGESTION_URL"), values.get("DATABASE_READONLY_URL"))
    if bool(app_values[0]) != bool(app_values[1]):
        raise RuntimeError("Only one application URL is populated; refusing partial credential state")
    ca_value = values.get("DATABASE_SSLROOTCERT")
    if not ca_value:
        raise RuntimeError("DATABASE_SSLROOTCERT is not configured")
    ca = Path(ca_value)
    if not ca.is_absolute():
        ca = ROOT / ca
    if not ca.is_file() or ca.read_bytes()[:5] != b"-----":
        raise RuntimeError("Configured CA certificate is missing or not PEM encoded")
    if not CA_PATH.is_file() or sha(ca) != sha(CA_PATH):
        raise RuntimeError("Configured CA does not match the approved project certificate")
    opts = conninfo_to_dict(admin_url)
    if opts.get("sslmode") not in (None, "verify-full"):
        raise RuntimeError("Administrator URL must use sslmode=verify-full")
    if opts.get("host") != "aws-0-ap-southeast-1.pooler.supabase.com" or opts.get("port", "5432") != "5432":
        raise RuntimeError("Administrator endpoint does not match the verified Singapore Session Pooler")
    if opts.get("dbname", "postgres") != "postgres":
        raise RuntimeError("Unexpected database target")
    user = opts.get("user", "")
    if not user.startswith("postgres.") or len(user.split(".", 1)[1]) < 10:
        raise RuntimeError("Administrator username does not contain the expected project reference")
    return values, opts


def make_app_url(admin: dict[str, str], username: str, password: str, project_ref: str, ca_value: str) -> str:
    host = admin["host"]
    user = f"{username}.{project_ref}"
    netloc = f"{quote(user, safe='')}:{quote(password, safe='')}@{host}:5432"
    path = "/postgres"
    query = urlencode({"sslmode": "verify-full", "sslrootcert": ca_value, "connect_timeout": "10"}, quote_via=quote)
    return urlunsplit(("postgresql", netloc, path, query, ""))


def prepare_env_text(original: str, ingestion_url: str, readonly_url: str) -> str:
    updates = {"DATABASE_INGESTION_URL": ingestion_url, "DATABASE_READONLY_URL": readonly_url}
    seen: set[str] = set()
    out: list[str] = []
    for line in original.splitlines():
        match = re.match(r"^\s*(DATABASE_INGESTION_URL|DATABASE_READONLY_URL)\s*=", line)
        if match:
            key = match.group(1)
            if key in seen:
                raise RuntimeError(f"Duplicate {key} entry in environment file")
            out.append(f"{key}={updates[key]}")
            seen.add(key)
        else:
            out.append(line)
    for key, value in updates.items():
        if key not in seen:
            out.append(f"{key}={value}")
    return "\n".join(out).rstrip("\n") + "\n"


def atomic_replace_env(content: str) -> None:
    fd, temp_name = tempfile.mkstemp(prefix=".env.local.", suffix=".tmp", dir=ENV_PATH.parent)
    temp = Path(temp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, ENV_PATH)
    finally:
        if temp.exists():
            temp.unlink()


def preflight(conn: psycopg.Connection, expected_hashes: dict[str, str]) -> set[str]:
    row = conn.execute("SELECT current_database(), current_user, session_user, current_setting('server_version_num')::int, pg_catalog.pg_backend_pid()").fetchone()
    if row[:3] != ("postgres", "postgres", "postgres") or row[3] < 150000:
        raise RuntimeError("Connected database identity or PostgreSQL version is unexpected")
    if not conn.pgconn.ssl_in_use:
        raise RuntimeError("Admin connection is not using TLS")
    cert = conn.execute("SELECT ssl, version FROM pg_stat_ssl WHERE pid=pg_backend_pid()").fetchone()
    if not cert or not cert[0]:
        raise RuntimeError("PostgreSQL backend does not report encrypted TLS")
    schema = conn.execute("SELECT nspowner::regrole::text FROM pg_namespace n WHERE nspname='analytics'").fetchone()
    relations = {r[0] for r in conn.execute("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchall()}
    if not schema or schema[0] != "postgres" or relations != EXPECTED_RELATIONS:
        raise RuntimeError("Unexpected schema owner or analytics relations")
    all_project_roles = {r[0] for r in conn.execute("SELECT rolname FROM pg_roles WHERE rolname LIKE 'maven_%'").fetchall()}
    unexpected_project_roles = all_project_roles - set(ROLE_NAMES)
    if unexpected_project_roles:
        raise RuntimeError("Unexpected Maven-prefixed roles exist; refusing role provisioning")
    role_rows = conn.execute("SELECT rolname FROM pg_roles WHERE rolname = ANY(%s)", (list(ROLE_NAMES),)).fetchall()
    counts = {name: conn.execute(sql.SQL("SELECT count(*) FROM analytics.{}").format(sql.Identifier(name))).fetchone()[0]
              for name in ("dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions")}
    view_count = conn.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
    if any(counts.values()) or view_count:
        raise RuntimeError("Analytics objects are not empty; refusing role provisioning")
    public_schema = conn.execute("SELECT has_schema_privilege('public','analytics','USAGE'), has_schema_privilege('public','analytics','CREATE')").fetchone()
    public_tables = conn.execute("SELECT count(*) FROM information_schema.role_table_grants WHERE grantee='PUBLIC' AND table_schema='analytics'").fetchone()[0]
    if public_schema != (False, False) or public_tables:
        raise RuntimeError("Unexpected PUBLIC privileges exist on analytics; review before provisioning")
    hashes = source_hashes()
    if hashes != expected_hashes:
        raise RuntimeError("One or more DATA-05 dataset hashes differ from the approved baseline")
    return {r[0] for r in role_rows}


def execute_reviewed_script(conn: psycopg.Connection, path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"(?im)^\s*BEGIN\s*;\s*$", "", text)
    text = re.sub(r"(?im)^\s*COMMIT\s*;\s*$", "", text)
    with ClientCursor(conn) as cur:
        cur.execute(text)


def main() -> int:
    env_original: str | None = None
    env_updated = False
    report_path = ROOT / "outputs/statistics/database_security_validation.json"
    try:
        values, admin = read_environment()
        connection_report = json.loads(CONNECTION_REPORT.read_text(encoding="utf-8"))
        runtime_report = json.loads(RUNTIME_REPORT.read_text(encoding="utf-8"))
        data_report = json.loads(DATA_REPORT.read_text(encoding="utf-8"))
        if connection_report.get("checks", {}).get("connection", {}).get("status") != "PASS":
            raise RuntimeError("Latest DB-03A connection report is not PASS")
        if runtime_report.get("final_status") != "DONE" or runtime_report.get("final_row_counts", {}).get("view") != 0:
            raise RuntimeError("DB-03B runtime report is not DONE or schema is not empty")
        expected_hashes = dict(data_report["source_hashes_after"])
        expected_hashes["final_dataset"] = data_report["final_dataset"]["sha256"]
        if runtime_report.get("source_hashes_after") != expected_hashes:
            raise RuntimeError("DB-03B source hash baseline does not match DATA-05")
        project_ref = admin["user"].split(".", 1)[1]
        existing_app_urls = bool(values.get("DATABASE_INGESTION_URL"))
        if existing_app_urls:
            ing_opts = conninfo_to_dict(values["DATABASE_INGESTION_URL"])
            read_opts = conninfo_to_dict(values["DATABASE_READONLY_URL"])
            expected_users = (f"maven_ingestion_login.{project_ref}", f"maven_dashboard_login.{project_ref}")
            for opts, expected_user in zip((ing_opts, read_opts), expected_users):
                if (opts.get("user") != expected_user or opts.get("host") != admin.get("host")
                    or opts.get("port") != "5432" or opts.get("dbname") != "postgres"
                    or opts.get("sslmode") != "verify-full"):
                    raise RuntimeError("Existing application URLs do not match the approved roles and endpoint")
            password_ing, password_read = ing_opts.get("password"), read_opts.get("password")
            if not password_ing or not password_read or password_ing == password_read:
                raise RuntimeError("Existing application passwords are empty or not independent")
        else:
            password_ing = secrets.token_urlsafe(48)
            password_read = secrets.token_urlsafe(48)
        ca_value = values["DATABASE_SSLROOTCERT"] or "database/certs/prod-ca-2021.crt"
        ingestion_url = values.get("DATABASE_INGESTION_URL") if existing_app_urls else make_app_url(admin, "maven_ingestion_login", password_ing, project_ref, ca_value)
        readonly_url = values.get("DATABASE_READONLY_URL") if existing_app_urls else make_app_url(admin, "maven_dashboard_login", password_read, project_ref, ca_value)
        env_original = ENV_PATH.read_text(encoding="utf-8")
        env_updated_text = prepare_env_text(env_original, ingestion_url, readonly_url)

        # Validate endpoint, certificate chain and target before touching .env or roles.
        admin_conn = psycopg.connect(values["DATABASE_ADMIN_URL"], sslmode="verify-full", sslrootcert=str(CA_PATH), connect_timeout=10)
        try:
            present_roles = preflight(admin_conn, expected_hashes)
            if present_roles:
                if present_roles != set(ROLE_NAMES) or not existing_app_urls:
                    raise RuntimeError("Partial/conflicting application role state; refusing to alter it")
                attrs = admin_conn.execute(
                    "SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls "
                    "FROM pg_roles WHERE rolname = ANY(%s)", (list(ROLE_NAMES),)
                ).fetchall()
                if len(attrs) != 4 or any(x[1] != x[0].endswith("_login") or not x[2] or any(x[3:]) for x in attrs):
                    raise RuntimeError("Existing application role attributes do not match approved contract")
                memberships = admin_conn.execute(
                    "SELECT m.rolname,p.rolname,a.admin_option,a.inherit_option,a.set_option FROM pg_auth_members a "
                    "JOIN pg_roles m ON m.oid=a.member JOIN pg_roles p ON p.oid=a.roleid WHERE m.rolname=ANY(%s)",
                    (list(ROLE_NAMES),)
                ).fetchall()
                expected_memberships = {("maven_ingestion_login", "maven_ingestion"),
                                        ("maven_dashboard_login", "maven_dashboard_reader")}
                if ({(x[0],x[1]) for x in memberships} != expected_memberships
                    or any(x[2] or not x[3] or not x[4] for x in memberships)):
                    raise RuntimeError("Existing memberships do not match approved contract")
                admin_conn.commit()
                for url, expected_user in ((values["DATABASE_INGESTION_URL"], "maven_ingestion_login"),
                                           (values["DATABASE_READONLY_URL"], "maven_dashboard_login")):
                    with psycopg.connect(url, sslmode="verify-full", sslrootcert=str(CA_PATH), connect_timeout=10) as app_conn:
                        row = app_conn.execute("SELECT current_user, session_user, current_database()").fetchone()
                        if row != (expected_user, expected_user, "postgres") or not app_conn.pgconn.ssl_in_use:
                            raise RuntimeError("Existing application login did not authenticate as its direct role")
                print("Application roles already match the approved contract; no changes or password rotation were performed.")
                return 0
            # Keep the generated credentials durably recoverable before committing role changes.
            if not existing_app_urls:
                atomic_replace_env(env_updated_text)
                env_updated = True
            # End the implicit read transaction created by preflight so the
            # explicit block below is the top-level transaction and commits.
            admin_conn.commit()
            with admin_conn.transaction():
                execute_reviewed_script(admin_conn, ROLE_SCRIPT)
                for name, password in (("maven_ingestion_login", password_ing), ("maven_dashboard_login", password_read)):
                    statement = sql.SQL(
                        "CREATE ROLE {} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE "
                        "NOREPLICATION NOBYPASSRLS PASSWORD {}"
                    ).format(sql.Identifier(name), sql.Literal(password))
                    admin_conn.execute(statement)
                admin_conn.execute("GRANT maven_ingestion TO maven_ingestion_login")
                admin_conn.execute("GRANT maven_dashboard_reader TO maven_dashboard_login")
                roles = admin_conn.execute(
                    "SELECT rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls "
                    "FROM pg_roles WHERE rolname = ANY(%s) ORDER BY rolname", (list(ROLE_NAMES),)
                ).fetchall()
                if len(roles) != 4 or any(r[2] is False or any(r[3:]) for r in roles):
                    raise RuntimeError("Post-provision role attributes failed validation")
                memberships = admin_conn.execute(
                    "SELECT member.rolname, parent.rolname, m.admin_option, m.inherit_option, m.set_option "
                    "FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member "
                    "JOIN pg_roles parent ON parent.oid=m.roleid "
                    "WHERE member.rolname = ANY(%s)", (list(ROLE_NAMES),)
                ).fetchall()
                expected_memberships = {("maven_ingestion_login", "maven_ingestion"),
                                        ("maven_dashboard_login", "maven_dashboard_reader")}
                if {(m[0], m[1]) for m in memberships} != expected_memberships or any(m[2] or not m[3] or not m[4] for m in memberships):
                    raise RuntimeError("Role membership options differ from approved INHERIT/SET/no-admin contract")
        except Exception:
            if env_updated and env_original is not None:
                atomic_replace_env(env_original)
                env_updated = False
            raise
        finally:
            admin_conn.close()

        # Exercise independent logins before reporting provisioning as complete.
        for url, expected_user in ((ingestion_url, f"maven_ingestion_login.{project_ref}"),
                                   (readonly_url, f"maven_dashboard_login.{project_ref}")):
            with psycopg.connect(url, sslmode="verify-full", sslrootcert=str(CA_PATH), connect_timeout=10) as app_conn:
                row = app_conn.execute("SELECT current_user, session_user, current_database()").fetchone()
                actual_user = expected_user.split(".", 1)[0]
                if row != (actual_user, actual_user, "postgres") or not app_conn.pgconn.ssl_in_use:
                    raise RuntimeError("Independent application authentication did not match expected identity/TLS")
        print("Role provisioning completed; application credentials were stored in ignored database/.env.local.")
        print("No role passwords, connection strings, or password verifiers were printed.")
        return 0
    except Exception as exc:
        print(json.dumps(redact_error(exc), ensure_ascii=False))
        if env_updated:
            print("Application URLs may have been safely written; inspect only whether variables are populated, not their values.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
