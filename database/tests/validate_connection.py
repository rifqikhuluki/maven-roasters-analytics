"""Read-only validation of the configured Maven Roasters Supabase connection.

The script requires a CA certificate obtained from the Supabase Dashboard and
always enforces libpq ``sslmode=verify-full``. It intentionally performs only
SELECT statements and never prints connection information or exception text.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from dotenv import load_dotenv
from psycopg.conninfo import conninfo_to_dict


PROJECT_ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = PROJECT_ROOT / "database" / ".env.local"
REPORT_FILE = PROJECT_ROOT / "outputs" / "statistics" / "supabase_connection_validation.json"
CONNECT_TIMEOUT_SECONDS = 10
POSTGRESQL_MIN_VERSION_NUM = 150_000


def _configured_ca(dsn_options: dict[str, str]) -> tuple[Path | None, str | None]:
    """Return a configured CA path without exposing the path in diagnostics."""
    candidates: list[tuple[str, str | None]] = [
        ("DATABASE_SSLROOTCERT", os.getenv("DATABASE_SSLROOTCERT")),
        ("PGSSLROOTCERT", os.getenv("PGSSLROOTCERT")),
        ("connection-string sslrootcert", dsn_options.get("sslrootcert")),
    ]

    default_root = Path.home() / ".postgresql" / "root.crt"
    candidates.append(("libpq default root certificate", str(default_root)))

    for source, raw_path in candidates:
        if not raw_path:
            continue
        candidate = Path(raw_path).expanduser()
        if not candidate.is_absolute():
            candidate = PROJECT_ROOT / candidate
        try:
            if candidate.is_file() and candidate.stat().st_size > 0:
                return candidate.resolve(), source
        except OSError:
            continue
    return None, None


def _check(status: str, detail: str, **extra: Any) -> dict[str, Any]:
    return {"status": status, "detail": detail, **extra}


def _write_report(report: dict[str, Any]) -> None:
    REPORT_FILE.parent.mkdir(parents=True, exist_ok=True)
    REPORT_FILE.write_text(
        json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
        encoding="utf-8",
    )


def main() -> int:
    report: dict[str, Any] = {
        "task": "DB-03A",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(),
        "connection_method": "Supabase Session Pooler (owner-provided DATABASE_ADMIN_URL)",
        "environment": {
            "python_version": sys.version.split()[0],
            "psycopg_version": psycopg.__version__,
            "dotenv_version": None,
            "env_file_exists": ENV_FILE.is_file(),
            "admin_url_defined": False,
            "ingestion_url_populated": False,
            "readonly_url_populated": False,
            "connection_url_or_password_recorded": False,
        },
        "security": {
            "sslmode_requested": "verify-full",
            "certificate_verification": "NOT_RUN",
            "client_tls": "NOT_RUN",
            "database_backend_tls": "NOT_RUN",
            "queries_read_only": True,
            "secrets_in_report": False,
        },
        "target": {
            "configured_project_name": "maven-roasters-analytics",
            "project_name_verifiable_via_postgresql_protocol": False,
            "target_identity_note": (
                "PostgreSQL does not expose the Supabase dashboard project display name; "
                "the configured connection endpoint is the owner-provided target."
            ),
        },
        "checks": {},
        "database": None,
        "schema_state": None,
        "database_size_bytes": None,
        "connection_error": None,
        "final_status": "BLOCKED",
        "database_mutations_performed": False,
    }

    if not ENV_FILE.is_file():
        report["checks"]["environment_file"] = _check("FAIL", "database/.env.local does not exist.")
        _write_report(report)
        print("FAIL: database/.env.local is missing; no connection attempted.")
        return 1

    load_dotenv(ENV_FILE, override=False)
    try:
        from importlib.metadata import version

        report["environment"]["dotenv_version"] = version("python-dotenv")
    except Exception:
        report["environment"]["dotenv_version"] = "unknown"

    admin_dsn = os.getenv("DATABASE_ADMIN_URL", "").strip()
    report["environment"]["admin_url_defined"] = bool(admin_dsn)
    report["environment"]["ingestion_url_populated"] = bool(
        os.getenv("DATABASE_INGESTION_URL", "").strip()
    )
    report["environment"]["readonly_url_populated"] = bool(
        os.getenv("DATABASE_READONLY_URL", "").strip()
    )
    report["checks"]["environment_file"] = _check("PASS", "Environment file exists; values suppressed.")
    report["checks"]["admin_credential_present"] = _check(
        "PASS" if admin_dsn else "FAIL",
        "DATABASE_ADMIN_URL is nonempty." if admin_dsn else "DATABASE_ADMIN_URL is empty.",
    )
    ingestion_dsn = os.getenv("DATABASE_INGESTION_URL", "").strip()
    readonly_dsn = os.getenv("DATABASE_READONLY_URL", "").strip()
    app_urls_empty = not ingestion_dsn and not readonly_dsn
    app_urls_complete = bool(ingestion_dsn) and bool(readonly_dsn)
    app_urls_valid = app_urls_empty
    if app_urls_complete and admin_dsn:
        try:
            admin_options = conninfo_to_dict(admin_dsn)
            ingestion_options = conninfo_to_dict(ingestion_dsn)
            readonly_options = conninfo_to_dict(readonly_dsn)
            project_ref = admin_options.get("user", "").rsplit(".", 1)[-1]
            app_urls_valid = all(
                options.get("host") == admin_options.get("host")
                and options.get("port", "5432") == admin_options.get("port", "5432")
                and options.get("dbname", "postgres") == admin_options.get("dbname", "postgres")
                and options.get("sslmode") == "verify-full"
                and options.get("user", "").rsplit(".", 1)[-1] == project_ref
                for options in (ingestion_options, readonly_options)
            ) and ingestion_options.get("user", "").split(".", 1)[0] == "maven_ingestion_login" \
                and readonly_options.get("user", "").split(".", 1)[0] == "maven_dashboard_login" \
                and ingestion_options.get("password") != readonly_options.get("password")
        except Exception:
            app_urls_valid = False
    report["checks"]["application_credentials_state"] = _check(
        "PASS" if app_urls_valid else "FAIL",
        "Both application URLs are empty before DB-03C, or both are populated with distinct role-specific verify-full URLs for the administrator target; values suppressed."
        if app_urls_valid else "Application URLs are partial or do not match the verified target; values suppressed.",
    )

    if not admin_dsn:
        report["connection_error"] = {
            "category": "MISSING_CREDENTIAL",
            "message": "DATABASE_ADMIN_URL is empty; connection was not attempted.",
        }
        _write_report(report)
        print("FAIL: DATABASE_ADMIN_URL is empty; connection not attempted.")
        return 1

    try:
        dsn_options = conninfo_to_dict(admin_dsn)
    except Exception:
        report["connection_error"] = {
            "category": "INVALID_CONNECTION_CONFIGURATION",
            "message": "Connection settings could not be parsed; sensitive details suppressed.",
        }
        report["checks"]["connection_configuration"] = _check(
            "FAIL", "Connection settings could not be parsed."
        )
        _write_report(report)
        print("FAIL: connection configuration invalid; details suppressed.")
        return 1

    pooler_host = dsn_options.get("host", "").lower()
    pooler_port = dsn_options.get("port", "5432")
    is_session_pooler = pooler_host.endswith(".pooler.supabase.com") and pooler_port == "5432"
    report["checks"]["session_pooler_target"] = _check(
        "PASS" if is_session_pooler else "FAIL",
        "Configured endpoint matches the Supabase shared Session Pooler host and port."
        if is_session_pooler
        else "Configured endpoint does not match the Supabase Session Pooler host/port; no connection attempted.",
    )
    if not is_session_pooler:
        _write_report(report)
        print("FAIL: configured target is not a Supabase Session Pooler endpoint; details suppressed.")
        return 1

    ca_path, ca_source = _configured_ca(dsn_options)
    if ca_path is None:
        report["security"]["certificate_verification"] = "NOT_CONFIGURED"
        report["checks"]["trusted_ca_certificate"] = _check(
            "FAIL",
            "Supabase CA certificate unavailable. Configure DATABASE_SSLROOTCERT or PGSSLROOTCERT, "
            "or place the downloaded CA at ~/.postgresql/root.crt; no weaker SSL mode was attempted.",
        )
        report["checks"]["connection"] = _check("NOT_RUN", "Blocked by missing trusted CA certificate.")
        report["checks"]["server_version"] = _check("NOT_RUN", "No connection was established.")
        report["checks"]["database_identity"] = _check("NOT_RUN", "No connection was established.")
        report["checks"]["schema_and_roles"] = _check("NOT_RUN", "No connection was established.")
        report["checks"]["database_size"] = _check("NOT_RUN", "No connection was established.")
        report["security"]["certificate_source"] = None
        _write_report(report)
        print(
            "BLOCKED: no configured Supabase CA certificate; connection was not attempted. "
            "See outputs/statistics/supabase_connection_validation.json."
        )
        return 2

    report["security"]["certificate_source"] = ca_source
    conn: psycopg.Connection[Any] | None = None
    try:
        # Explicit connect kwargs override weaker sslmode/timeout options in the
        # supplied DSN. No fallback to require/prefer or plaintext is possible.
        conn = psycopg.connect(
            admin_dsn,
            sslmode="verify-full",
            sslrootcert=str(ca_path),
            connect_timeout=CONNECT_TIMEOUT_SECONDS,
            autocommit=False,
            options="-c default_transaction_read_only=on",
        )
        report["security"]["certificate_verification"] = "VERIFIED_BY_LIBPQ_VERIFY_FULL"
        report["checks"]["trusted_ca_certificate"] = _check(
            "PASS", "A configured CA file was used with verify-full.", source=ca_source
        )
        client_tls = bool(conn.pgconn.ssl_in_use)
        protocol = None
        if client_tls:
            try:
                raw_protocol = conn.pgconn.ssl_attribute("protocol")
                protocol = (
                    raw_protocol.decode("utf-8", errors="replace")
                    if isinstance(raw_protocol, bytes)
                    else raw_protocol
                )
            except Exception:
                protocol = None
        report["security"]["client_tls"] = {
            "status": "PASS" if client_tls else "FAIL",
            "encrypted": client_tls,
            "protocol": protocol,
            "identity_verified": client_tls,
        }
        report["checks"]["client_tls_and_server_identity"] = _check(
            "PASS" if client_tls else "FAIL",
            "Client-to-pooler TLS is active and verify-full certificate/hostname validation succeeded."
            if client_tls
            else "Client-to-pooler TLS is not active.",
        )

        conn.execute("SET TRANSACTION READ ONLY")
        version_text, version_num, database_name, current_user, session_user = conn.execute(
            "SELECT version(), current_setting('server_version_num')::integer, "
            "current_database(), current_user, session_user"
        ).fetchone()
        report["database"] = {
            "version": version_text,
            "server_version_num": version_num,
            "database_name": database_name,
            "current_user": current_user,
            "session_user": session_user,
        }
        version_ok = version_num >= POSTGRESQL_MIN_VERSION_NUM
        report["checks"]["server_version"] = _check(
            "PASS" if version_ok else "FAIL",
            "PostgreSQL compatibility target is met."
            if version_ok
            else "Server version is older than PostgreSQL 15.",
        )
        report["checks"]["connection"] = _check("PASS", "Administrator connection succeeded.")
        report["checks"]["database_identity"] = _check(
            "PASS" if database_name else "FAIL",
            "Connected database and effective/session users were retrieved.",
        )

        schema_exists = conn.execute(
            "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'analytics')"
        ).fetchone()[0]
        tables = conn.execute(
            "SELECT c.relname, c.relkind "
            "FROM pg_catalog.pg_class AS c "
            "JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'analytics' AND c.relkind IN ('r','p','v','m') "
            "ORDER BY c.relname"
        ).fetchall()
        roles = conn.execute(
            "SELECT rolname, rolcanlogin FROM pg_catalog.pg_roles "
            "WHERE rolname IN ('maven_ingestion', 'maven_dashboard_reader') "
            "ORDER BY rolname"
        ).fetchall()
        report["schema_state"] = {
            "analytics_schema_exists": bool(schema_exists),
            "relations": [{"name": name, "kind": kind} for name, kind in tables],
            "maven_roles": [{"name": name, "can_login": can_login} for name, can_login in roles],
        }
        report["checks"]["schema_and_roles"] = _check(
            "PASS", "Existing analytics schema, relations, and Maven role names were inspected."
        )

        size_bytes = conn.execute("SELECT pg_catalog.pg_database_size(current_database())").fetchone()[0]
        report["database_size_bytes"] = size_bytes
        report["checks"]["database_size"] = _check("PASS", "Current database size was read.")

        backend_ssl: tuple[bool, str | None] | None = None
        try:
            backend_ssl = conn.execute(
                "SELECT ssl, version FROM pg_catalog.pg_stat_ssl WHERE pid = pg_backend_pid()"
            ).fetchone()
        except psycopg.Error:
            backend_ssl = None
        report["security"]["database_backend_tls"] = (
            {"status": "AVAILABLE", "encrypted": backend_ssl[0], "protocol": backend_ssl[1]}
            if backend_ssl
            else {"status": "UNAVAILABLE", "encrypted": None, "protocol": None}
        )
        report["checks"]["database_backend_tls"] = _check(
            "PASS" if backend_ssl and backend_ssl[0] else "FAIL" if backend_ssl else "NOT_RUN",
            "pg_stat_ssl reports the PostgreSQL backend connection as encrypted."
            if backend_ssl and backend_ssl[0]
            else "pg_stat_ssl reports the backend connection without SSL."
            if backend_ssl
            else "pg_stat_ssl was unavailable to this session.",
        )

        conn.rollback()
        checks = report["checks"].values()
        failed = any(item["status"] == "FAIL" for item in checks)
        report["final_status"] = "FAIL" if failed else "DONE"
        _write_report(report)
        print("Connection validation completed; no database mutations performed.")
        print(f"Final status: {report['final_status']}")
        print(f"Report: {REPORT_FILE.relative_to(PROJECT_ROOT)}")
        return 0 if not failed else 1
    except Exception as exc:  # Never serialize/print libpq exception text or DSN.
        sqlstate = getattr(exc, "sqlstate", None)
        report["connection_error"] = {
            "category": type(exc).__name__,
            "sqlstate": sqlstate,
            "message": "Connection or read-only validation failed; sensitive details suppressed.",
        }
        report["checks"]["connection"] = _check(
            "FAIL", "Connection/read-only query failed; details suppressed."
        )
        report["final_status"] = "FAIL"
        if conn is not None:
            try:
                conn.rollback()
            except Exception:
                pass
        _write_report(report)
        print("FAIL: connection/read-only validation failed; details suppressed.")
        print(f"Report: {REPORT_FILE.relative_to(PROJECT_ROOT)}")
        return 1
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
