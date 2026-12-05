"""Independent DB-03C authentication and effective privilege checks.

Validation is read-only except rollback-only fixture/denial tests. This script
never provisions roles, rotates passwords, or records credential values.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import argparse
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from dotenv import dotenv_values, load_dotenv
from psycopg import ClientCursor
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[2]
ENV = ROOT / "database/.env.local"
CA = ROOT / "database/certs/prod-ca-2021.crt"
REPORT = ROOT / "outputs/statistics/database_security_validation.json"
DATA_REPORT = ROOT / "outputs/statistics/final_data_validation.json"
TABLES = ("dim_products", "dim_stores", "dim_date", "dim_time", "fact_transactions")
RELATIONS = tuple(f"analytics.{x}" for x in (*TABLES, "v_transactions_enriched"))
ROLE_NAMES = ("maven_ingestion", "maven_dashboard_reader", "maven_ingestion_login", "maven_dashboard_login")
SOURCES = {
    "raw_workbook": ROOT / "data/raw/coffee_shop_sales.xlsx",
    "cleaned_intermediate": ROOT / "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
    "enriched_intermediate": ROOT / "data/processed/coffee_shop_sales_enriched_intermediate.csv",
    "final_dataset": ROOT / "data/processed/coffee_shop_sales_cleaned.csv",
}

def add(r, cid, category, name, status, expected, actual, detail=""):
    r["checks"].append({"check_id":cid,"category":category,"name":name,"status":status,"expected":expected,"actual":actual,"detail":detail})

def source_hashes():
    return {k:hashlib.sha256(p.read_bytes()).hexdigest() for k,p in SOURCES.items()}

def connect(variable):
    dsn=os.environ.get(variable)
    if not dsn: raise RuntimeError(f"{variable} is empty")
    opts=conninfo_to_dict(dsn)
    admin=conninfo_to_dict(os.environ["DATABASE_ADMIN_URL"])
    ssl_ok = opts.get("sslmode") == "verify-full" if variable != "DATABASE_ADMIN_URL" else opts.get("sslmode") in (None, "verify-full")
    expected_user={"DATABASE_ADMIN_URL":"postgres","DATABASE_INGESTION_URL":"maven_ingestion_login","DATABASE_READONLY_URL":"maven_dashboard_login"}[variable]
    actual_user=opts.get("user","").split(".",1)[0]
    project_match=opts.get("user","").rsplit(".",1)[-1]==admin.get("user","").rsplit(".",1)[-1]
    host_ok=opts.get("host")=="aws-0-ap-southeast-1.pooler.supabase.com" and opts.get("host")==admin.get("host")
    if not ssl_ok or not host_ok or opts.get("port")!="5432" or opts.get("dbname", "postgres")!="postgres" or actual_user!=expected_user or not project_match:
        raise RuntimeError(f"{variable} endpoint or SSL options differ from the verified target")
    return psycopg.connect(dsn,sslmode="verify-full",sslrootcert=str(CA),connect_timeout=10,application_name="maven-roasters-db03c-security-validation")

def auth(r, conn, expected, cid):
    identity=conn.execute("SELECT current_user,session_user,current_database(),current_setting('server_version_num')::int").fetchone()
    tls=conn.execute("SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()").fetchone()
    ok=identity[:3]==(expected,expected,"postgres") and identity[3]>=150000 and conn.pgconn.ssl_in_use and tls and tls[0]
    add(r,cid,"authentication",f"Independent login authentication {expected}","PASS" if ok else "FAIL",
        {"user":expected,"database":"postgres","verify_full":True,"TLS":True},
        {"user":identity[0],"session_user":identity[1],"database":identity[2],"version_num":identity[3],"client_tls":bool(conn.pgconn.ssl_in_use),"backend_tls":bool(tls and tls[0]),"protocol":tls[1] if tls else None})

def deny(r, conn, cid, name, statement):
    state=None
    try:
        with conn.transaction(): conn.execute(statement)
    except psycopg.Error as exc: state=exc.sqlstate
    finally:
        # Also discard any successful no-op or unexpected grant before the next test.
        conn.rollback()
    add(r,cid,"authorization_negative",name,"PASS" if state=="42501" else "FAIL","SQLSTATE 42501",state,"Unrelated SQL errors do not count as permission denial.")

def query(r, conn, cid, name, statement):
    try:
        conn.execute(statement).fetchall(); status="PASS"; actual="query succeeded"
    except psycopg.Error as exc: status="FAIL"; actual=exc.sqlstate
    add(r,cid,"authorization_positive",name,status,"query succeeds",actual)

def privilege_matrix(admin, role):
    usage,create=admin.execute("SELECT has_schema_privilege(%s,'analytics','USAGE'),has_schema_privilege(%s,'analytics','CREATE')",(role,role)).fetchone()
    table={}
    for rel in RELATIONS:
        values=admin.execute("SELECT has_table_privilege(%s,%s,'SELECT'),has_table_privilege(%s,%s,'INSERT'),has_table_privilege(%s,%s,'UPDATE'),has_table_privilege(%s,%s,'DELETE'),has_table_privilege(%s,%s,'TRUNCATE'),has_table_privilege(%s,%s,'REFERENCES'),has_table_privilege(%s,%s,'TRIGGER')",(role,rel,role,rel,role,rel,role,rel,role,rel,role,rel,role,rel)).fetchone()
        table[rel]=dict(zip(("select","insert","update","delete","truncate","references","trigger"),values))
    columns=admin.execute("SELECT has_column_privilege(%s,'analytics.fact_transactions','transaction_id','INSERT'),has_column_privilege(%s,'analytics.fact_transactions','unit_price','INSERT'),has_column_privilege(%s,'analytics.fact_transactions','revenue','INSERT')",(role,role,role)).fetchone()
    return {"schema_usage":usage,"schema_create":create,"relations":table,"fact_insert_columns":dict(zip(("transaction_id","unit_price","revenue"),columns))}

def fixture(r, conn, pk):
    try:
        with conn.transaction():
            conn.execute("INSERT INTO analytics.dim_products VALUES (%s,'DB-03C Test','Fixture','Rollback Product')",(pk,))
            conn.execute("INSERT INTO analytics.dim_stores VALUES (%s,'DB-03C Test Store')",(pk,))
            conn.execute("INSERT INTO analytics.dim_date VALUES ('2024-02-29',2024,2,'2024-02',1,'2024-W09','Thursday',4,false)")
            conn.execute("INSERT INTO analytics.dim_time VALUES ('10:15:30',10,'Morning')")
            conn.execute("INSERT INTO analytics.fact_transactions (transaction_id,product_id,store_id,transaction_date,transaction_time,transaction_qty,unit_price) VALUES (%s,%s,%s,'2024-02-29','10:15:30',2,3.25)",(pk,pk,pk))
            rev=conn.execute("SELECT revenue FROM analytics.fact_transactions WHERE transaction_id=%s",(pk,)).fetchone()[0]
            row=conn.execute("SELECT transaction_id,revenue,day_name,is_weekend,time_period FROM analytics.v_transactions_enriched WHERE transaction_id=%s",(pk,)).fetchone()
            if str(rev)!="6.50" or row!=(pk,rev,"Thursday",False,"Morning"): raise AssertionError("fixture projection mismatch")
        add(r,"ING-POS-001","authorization_positive","Ingestion inserts fixture, reads generated revenue and queries view","PASS","revenue 6.50 and correct projection","matched; transaction rolled back")
    except Exception as exc:
        add(r,"ING-POS-001","authorization_positive","Ingestion fixture","FAIL","fixture succeeds",getattr(exc,"sqlstate",type(exc).__name__))

def main():
    parser=argparse.ArgumentParser(description="Read-only DB-03C security tests; never provisions or rotates roles.")
    parser.add_argument("--data-api-owner-confirmed-disabled",action="store_true",help="Record the project owner's manual confirmation that Supabase Data API remains disabled.")
    args=parser.parse_args()
    load_dotenv(ENV,override=True)
    r={"task":"DB-03C","checked_at_utc":datetime.now(timezone.utc).isoformat(),"checks":[],"credentials_recorded":False,
       "connections":{},"privilege_matrix":{},"platform_roles":{},"default_privileges":[],"data_api":{"status":"PASS" if args.data_api_owner_confirmed_disabled else "NOT_RUN","verification_basis":"owner_confirmation" if args.data_api_owner_confirmed_disabled else None,"actual_setting":"disabled" if args.data_api_owner_confirmed_disabled else None,"independently_verified_via_postgresql":False,"reason":"Project owner confirmed Data API remains disabled; PostgreSQL cannot independently inspect Dashboard settings." if args.data_api_owner_confirmed_disabled else "Dashboard project settings cannot be verified through PostgreSQL; owner confirmation is required."},
       "repeat_deployment":{},"row_counts":{},"source_hashes_before":{},"source_hashes_after":{},"database_size_bytes":None,"failure":None}
    add(r,"DATAAPI-001","external_configuration","Supabase Data API remains disabled by owner confirmation",
        "PASS" if args.data_api_owner_confirmed_disabled else "NOT_RUN","disabled",r["data_api"],
        "Owner confirmation is not independent PostgreSQL evidence." if args.data_api_owner_confirmed_disabled else "Manual owner confirmation required.")
    admin=ing=dash=None
    try:
        if not ENV.is_file(): raise RuntimeError("database/.env.local missing")
        env=dotenv_values(ENV)
        if not all(env.get(k) for k in ("DATABASE_ADMIN_URL","DATABASE_INGESTION_URL","DATABASE_READONLY_URL")): raise RuntimeError("Required protected connection values are empty")
        data=json.loads((ROOT/"outputs/statistics/final_data_validation.json").read_text(encoding="utf-8"))
        expected=dict(data["source_hashes_after"]); expected["final_dataset"]=data["final_dataset"]["sha256"]
        r["source_hashes_before"]=source_hashes()
        admin=connect("DATABASE_ADMIN_URL"); ing=connect("DATABASE_INGESTION_URL"); dash=connect("DATABASE_READONLY_URL")
        admin_opts=conninfo_to_dict(os.environ["DATABASE_ADMIN_URL"])
        app_opts=[conninfo_to_dict(os.environ[k]) for k in ("DATABASE_INGESTION_URL","DATABASE_READONLY_URL")]
        target={"method":"Supabase Session Pooler","database":"postgres","port":5432,
                "host_matches_verified_singapore_pooler":admin_opts.get("host")=="aws-0-ap-southeast-1.pooler.supabase.com",
                "application_hosts_match_admin":all(x.get("host")==admin_opts.get("host") for x in app_opts),
                "project_reference_matches_admin":all(x.get("user","").rsplit(".",1)[-1]==admin_opts.get("user","").rsplit(".",1)[-1] for x in app_opts),
                "all_application_urls_use_verify_full":all(x.get("sslmode")=="verify-full" for x in app_opts),
                "full_connection_strings_recorded":False}
        r["target"]=target
        target_ok=target["host_matches_verified_singapore_pooler"] and target["application_hosts_match_admin"] and target["project_reference_matches_admin"] and target["all_application_urls_use_verify_full"]
        add(r,"PRE-TARGET-001","preflight","Three connections use the owner-verified Session Pooler/project/database","PASS" if target_ok else "FAIL","same Singapore pooler, port 5432, database postgres, project reference; app URLs verify-full",target)
        a=admin.execute("SELECT current_database(),current_user,session_user,ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()").fetchone()
        if a[:3]!=("postgres","postgres","postgres") or not a[3] or not admin.pgconn.ssl_in_use: raise RuntimeError("Admin target/TLS mismatch")
        r["connections"]["administrator"]={"database":a[0],"current_user":a[1],"session_user":a[2],"sslmode":"verify-full","ca_verified":True,"backend_tls":a[3],"protocol":a[4]}
        ref=conninfo_to_dict(os.environ["DATABASE_ADMIN_URL"]).get("user","").rsplit(".",1)[-1]
        auth(r,ing,"maven_ingestion_login","AUTH-ING-001"); auth(r,dash,"maven_dashboard_login","AUTH-DASH-001")
        add(r,"AUTH-ADMIN-001","authentication","Administrator connection validated","PASS","postgres / postgres / TLS verify-full","verified")

        roles=admin.execute("SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=ANY(%s) ORDER BY rolname",(list(ROLE_NAMES),)).fetchall()
        attrs={x[0]:x[1:] for x in roles}; valid=set(attrs)==set(ROLE_NAMES)
        for name,x in attrs.items(): valid &= x[0]==name.endswith("_login") and x[1] and not any(x[2:])
        add(r,"ROLE-001","role_configuration","Four roles have approved LOGIN/NOLOGIN and safe attributes","PASS" if valid else "FAIL","two NOLOGIN groups and two restricted LOGINs",[{"role":x[0],"login":x[1],"inherit":x[2],"elevated_attributes":any(x[3:])} for x in roles])
        memberships=admin.execute("SELECT m.rolname,p.rolname,a.admin_option,a.inherit_option,a.set_option FROM pg_auth_members a JOIN pg_roles m ON m.oid=a.member JOIN pg_roles p ON p.oid=a.roleid WHERE m.rolname IN ('maven_ingestion_login','maven_dashboard_login')").fetchall()
        wanted={("maven_ingestion_login","maven_ingestion"),("maven_dashboard_login","maven_dashboard_reader")}
        ok={(x[0],x[1]) for x in memberships}==wanted and all(not x[2] and x[3] and x[4] for x in memberships)
        add(r,"ROLE-002","role_configuration","PG17 memberships are inherited/settable without ADMIN delegation","PASS" if ok else "FAIL",sorted(wanted),[{"member":x[0],"role":x[1],"admin":x[2],"inherit":x[3],"set":x[4]} for x in memberships])
        owner_memberships=admin.execute("SELECT p.rolname,a.admin_option FROM pg_auth_members a JOIN pg_roles m ON m.oid=a.member JOIN pg_roles p ON p.oid=a.roleid WHERE m.rolname='postgres' AND p.rolname=ANY(%s)",(list(ROLE_NAMES),)).fetchall()
        r["role_creator_membership_note"]={"creator":"postgres","memberships":[{"role":x[0],"admin_option":x[1]} for x in owner_memberships],"effect":"Owner/administrator membership created by PostgreSQL for the role creator; application logins do not inherit these grants."}
        cross=admin.execute("SELECT pg_has_role('maven_dashboard_login','maven_ingestion','MEMBER'),pg_has_role('maven_ingestion_login','maven_dashboard_reader','MEMBER'),pg_has_role('maven_ingestion_login','postgres','MEMBER'),pg_has_role('maven_dashboard_login','postgres','MEMBER')").fetchone()
        add(r,"ROLE-003","privilege_escalation","No cross-role or administrator membership","PASS" if not any(cross) else "FAIL",[False]*4,list(cross))

        matrix={name:privilege_matrix(admin,name) for name in ("maven_ingestion_login","maven_dashboard_login")}; r["privilege_matrix"]=matrix
        im=matrix["maven_ingestion_login"]; dm=matrix["maven_dashboard_login"]
        ingok=im["schema_usage"] and not im["schema_create"] and im["fact_insert_columns"]=={"transaction_id":True,"unit_price":True,"revenue":False}
        for rel,p in im["relations"].items():
            ingok &= p["select"] and not any(p[k] for k in ("update","delete","truncate","references","trigger"))
            ingok &= p["insert"]==(rel in {"analytics.dim_products","analytics.dim_stores","analytics.dim_date","analytics.dim_time"})
        dashok=dm["schema_usage"] and not dm["schema_create"] and not any(any(p[k] for k in ("insert","update","delete","truncate","references","trigger")) or not p["select"] for p in dm["relations"].values()) and not any(dm["fact_insert_columns"].values())
        add(r,"PRIV-ING-001","effective_privileges","Ingestion has SELECT and scoped INSERT only","PASS" if ingok else "FAIL","SELECT all; INSERT allowed dimensions/fact source columns; no other writes",im)
        add(r,"PRIV-DASH-001","effective_privileges","Dashboard has SELECT only","PASS" if dashok else "FAIL","SELECT all; no writes or schema CREATE",dm)
        owners=admin.execute("SELECT c.relname,c.relowner::regrole::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchall()
        ownok=all(x[1] not in ROLE_NAMES for x in owners)
        add(r,"PRIV-OWN-001","effective_privileges","Application roles own no analytics objects","PASS" if ownok else "FAIL","no application ownership",[list(x) for x in owners])

        platform_names=("anon","authenticated","service_role")
        platforms=admin.execute("SELECT rolname FROM pg_roles WHERE rolname=ANY(%s)",(list(platform_names),)).fetchall()
        platform={}; platformok=True
        for (name,) in platforms:
            p=privilege_matrix(admin,name); platform[name]=p
            platformok &= not p["schema_usage"] and not p["schema_create"] and not any(any(v.values()) for v in p["relations"].values())
        r["platform_roles"]={"present":platform,"absent":[x for x in platform_names if x not in platform]}
        add(r,"SEC-PLATFORM-001","exposure_audit","Supabase platform roles have no effective analytics access","PASS" if platformok else "FAIL","no analytics privileges",platform)
        public_schema=admin.execute("SELECT coalesce(bool_or(a.privilege_type IS NOT NULL),false) FROM pg_namespace n LEFT JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a ON a.grantee=0 WHERE n.nspname='analytics'").fetchone()[0]
        public_rel=admin.execute("SELECT coalesce(bool_or(a.privilege_type IS NOT NULL),false) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a ON a.grantee=0 WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchone()[0]
        r["public_acl"]={"schema_grant":public_schema,"relation_grant":public_rel}
        add(r,"SEC-PUBLIC-001","exposure_audit","PUBLIC has no analytics grants","PASS" if not public_schema and not public_rel else "FAIL",False,r["public_acl"])
        defaults=admin.execute("SELECT defaclrole::regrole::text,defaclobjtype,defaclacl::text FROM pg_default_acl WHERE defaclnamespace='analytics'::regnamespace ORDER BY 1,2").fetchall()
        r["default_privileges"]=[{"creator":x[0],"object_type":x[1],"acl":x[2]} for x in defaults]
        defaultok=any(x[0]=="postgres" and x[1]=="r" and "maven_dashboard_reader=r/postgres" in (x[2] or "") for x in defaults)
        add(r,"SEC-DEFAULT-001","exposure_audit","Creator-scoped analytics default privileges inspected","PASS" if defaultok else "WARNING","postgres-created tables grant dashboard SELECT; PUBLIC not granted",r["default_privileges"])
        other=admin.execute("SELECT nspname,has_schema_privilege('maven_ingestion_login',oid,'CREATE'),has_schema_privilege('maven_dashboard_login',oid,'CREATE') FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema','analytics') AND nspname NOT LIKE 'pg_toast%' AND (has_schema_privilege('maven_ingestion_login',oid,'CREATE') OR has_schema_privilege('maven_dashboard_login',oid,'CREATE'))").fetchall()
        add(r,"SEC-OTHER-SCHEMA-001","exposure_audit","No CREATE on other persistent schemas","PASS" if not other else "FAIL","none",[list(x) for x in other])
        unrelated=admin.execute("SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','analytics') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','f') AND (has_table_privilege('maven_ingestion_login',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') OR has_table_privilege('maven_dashboard_login',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')) LIMIT 100").fetchall()
        add(r,"SEC-UNRELATED-001","exposure_audit","No write privileges on unrelated persistent relations","PASS" if not unrelated else "FAIL","none",[list(x) for x in unrelated])
        secdef=admin.execute("SELECT n.nspname,p.proname,p.proowner::regrole::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('analytics','public') AND p.prosecdef AND (has_function_privilege('maven_ingestion_login',p.oid,'EXECUTE') OR has_function_privilege('maven_dashboard_login',p.oid,'EXECUTE'))").fetchall()
        function_metadata=admin.execute("SELECT p.proname,p.prokind,p.prorettype::regtype::text,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='rls_auto_enable'").fetchall()
        r["platform_security_definer_audit"]=[{"schema":"public","name":x[0],"kind":x[1],"return_type":x[2],"acl":x[3],"direct_call_sqlstate":r.get("event_trigger_direct_call_sqlstate")} for x in function_metadata]
        event_trigger_only=[x for x in secdef if x[0]=="public" and x[1]=="rls_auto_enable"]
        unexpected_secdef=[x for x in secdef if x not in event_trigger_only]
        r["accessible_security_definer_functions"]=[list(x) for x in secdef]
        if event_trigger_only:
            # PostgreSQL event-trigger return type cannot be invoked as an ordinary SQL function.
            try:
                with ing.transaction(): ing.execute("SELECT public.rls_auto_enable()")
                invoked=True
            except psycopg.Error as exc:
                invoked=False
                r["event_trigger_direct_call_sqlstate"]=exc.sqlstate
            callable_blocked = not invoked and r.get("event_trigger_direct_call_sqlstate") in ("42809", "0A000")
        else:
            callable_blocked=True
        func_ok=not unexpected_secdef and callable_blocked
        func_status="PASS" if func_ok else "FAIL"
        add(r,"SEC-FUNC-001","exposure_audit","Accessible SECURITY DEFINER paths inspected","PASS" if func_ok else "FAIL","no unexpected path; Supabase event trigger cannot be called as a normal function",{"accessible": [list(x) for x in secdef],"direct_event_trigger_call_blocked":callable_blocked,"sqlstate":r.get("event_trigger_direct_call_sqlstate")})

        for i,rel in enumerate(RELATIONS):
            query(r,ing,f"ING-SELECT-{i+1}",f"Ingestion SELECT {rel}",f"SELECT * FROM {rel} LIMIT 0")
            query(r,dash,f"DASH-SELECT-{i+1}",f"Dashboard SELECT {rel}",f"SELECT * FROM {rel} LIMIT 0")
        query(r,dash,"DASH-QUERY-001","Dashboard aggregate query","SELECT count(*),coalesce(sum(revenue),0) FROM analytics.v_transactions_enriched")
        query(r,dash,"DASH-QUERY-002","Dashboard filtered transaction explorer","SELECT transaction_id,transaction_date,transaction_time,revenue FROM analytics.v_transactions_enriched WHERE transaction_date>=DATE '2023-01-01' AND store_id=1 ORDER BY transaction_date,transaction_time,transaction_id LIMIT 25")
        fixture(r,ing,980000000000+(os.getpid()%1000000))
        # The successful fixture is inside the session's outer transaction;
        # roll it back immediately so later denied DDL cannot wait on its locks.
        ing.rollback()

        for cid,name,q in [
            ("ING-DENY-UPDATE","Ingestion UPDATE","UPDATE analytics.dim_products SET product_type='x' WHERE product_id=1"),
            ("ING-DENY-DELETE","Ingestion DELETE","DELETE FROM analytics.dim_products WHERE product_id=1"),
            ("ING-DENY-TRUNCATE","Ingestion TRUNCATE","TRUNCATE analytics.dim_products"),
            ("ING-DENY-CREATE","Ingestion CREATE persistent table","CREATE TABLE analytics.db03c_forbidden(id integer)"),
            ("ING-DENY-ALTER","Ingestion ALTER table","ALTER TABLE analytics.dim_products ADD COLUMN db03c_forbidden integer"),
            ("ING-DENY-DROP","Ingestion DROP table","DROP TABLE analytics.dim_products"),
            ("ING-DENY-GRANT-PRIV","Ingestion GRANT unauthorized default privilege","ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA analytics GRANT SELECT ON TABLES TO maven_dashboard_login"),
            ("ING-DENY-GRANT","Ingestion GRANT unauthorized role membership","GRANT maven_dashboard_reader TO maven_ingestion_login"),
            ("ING-DENY-SET-ADMIN","Ingestion SET ROLE admin","SET ROLE postgres"),
            ("ING-DENY-SET-DASH","Ingestion SET ROLE dashboard","SET ROLE maven_dashboard_reader"),
        ]: deny(r,ing,cid,name,q)
        for cid,name,q in [
            ("DASH-DENY-INSERT","Dashboard INSERT","INSERT INTO analytics.dim_products VALUES(991,'x','x','x')"),
            ("DASH-DENY-UPDATE","Dashboard UPDATE","UPDATE analytics.dim_products SET product_type='x' WHERE product_id=1"),
            ("DASH-DENY-DELETE","Dashboard DELETE","DELETE FROM analytics.dim_products WHERE product_id=1"),
            ("DASH-DENY-TRUNCATE","Dashboard TRUNCATE","TRUNCATE analytics.dim_products"),
            ("DASH-DENY-CREATE","Dashboard CREATE persistent table","CREATE TABLE analytics.db03c_forbidden(id integer)"),
            ("DASH-DENY-ALTER","Dashboard ALTER table","ALTER TABLE analytics.dim_products ADD COLUMN db03c_forbidden integer"),
            ("DASH-DENY-DROP","Dashboard DROP table","DROP TABLE analytics.dim_products"),
            ("DASH-DENY-GRANT-PRIV","Dashboard GRANT unauthorized default privilege","ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA analytics GRANT SELECT ON TABLES TO maven_ingestion_login"),
            ("DASH-DENY-GRANT","Dashboard GRANT unauthorized role membership","GRANT maven_ingestion TO maven_dashboard_login"),
            ("DASH-DENY-SET-ADMIN","Dashboard SET ROLE admin","SET ROLE postgres"),
            ("DASH-DENY-SET-ING","Dashboard SET ROLE ingestion","SET ROLE maven_ingestion"),
            ("DASH-DENY-LOCK","Dashboard SELECT FOR UPDATE","SELECT transaction_id FROM analytics.fact_transactions FOR UPDATE"),
        ]: deny(r,dash,cid,name,q)
        temp=admin.execute("SELECT has_database_privilege('maven_ingestion_login',current_database(),'TEMP'),has_database_privilege('maven_dashboard_login',current_database(),'TEMP')").fetchone()
        r["temporary_privileges"]={"ingestion":temp[0],"dashboard":temp[1],"note":"Database TEMP is distinct from persistent schema CREATE and is not changed."}
        add(r,"SEC-TEMP-001","exposure_audit","TEMP privilege distinguished from persistent access","PASS","recorded, no global change",r["temporary_privileges"])

        # Reapply all setup scripts in one outer transaction, then always roll back.
        # Release read locks held by prior SELECT checks before CREATE OR REPLACE VIEW.
        ing.rollback(); dash.rollback()
        before=admin.execute("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchone()[0]
        try:
            with admin.transaction():
                for relpath in ("database/schema.sql","database/indexes.sql","database/views.sql","database/roles.sql"):
                    text=(ROOT/relpath).read_text(encoding="utf-8")
                    text=re.sub(r"(?im)^\s*BEGIN\s*;\s*$","",text); text=re.sub(r"(?im)^\s*COMMIT\s*;\s*$","",text)
                    with ClientCursor(admin) as cur: cur.execute(text)
                after=admin.execute("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchone()[0]
                if after!=before: raise AssertionError("relation set changed")
                raise RuntimeError("ROLLBACK_SAFE_REPLAY")
        except RuntimeError as exc:
            if str(exc)!="ROLLBACK_SAFE_REPLAY": raise
        memberships_after=admin.execute("SELECT m.rolname,p.rolname,a.admin_option,a.inherit_option,a.set_option FROM pg_auth_members a JOIN pg_roles m ON m.oid=a.member JOIN pg_roles p ON p.oid=a.roleid WHERE m.rolname IN ('maven_ingestion_login','maven_dashboard_login')").fetchall()
        memberships_after_ok={(x[0],x[1]) for x in memberships_after}=={("maven_ingestion_login","maven_ingestion"),("maven_dashboard_login","maven_dashboard_reader")} and all(not x[2] and x[3] and x[4] for x in memberships_after)
        if not memberships_after_ok: raise RuntimeError("Role memberships changed during rolled-back script replay")
        r["repeat_deployment"]={"scripts":["schema.sql","indexes.sql","views.sql","roles.sql"],"method":"replayed transactionally then rolled back","relation_count_before":before,"no_committed_changes":True}
        add(r,"DB02-REPEAT-001","repeat_deployment","Repeated setup scripts replay safely in rollback transaction","PASS","4 scripts execute and no changes committed",r["repeat_deployment"])

        relation_names={x[0] for x in admin.execute("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='analytics' AND c.relkind IN ('r','p','v','m','f')").fetchall()}
        counts={t:admin.execute(f"SELECT count(*) FROM analytics.{t}").fetchone()[0] for t in TABLES}; view_count=admin.execute("SELECT count(*) FROM analytics.v_transactions_enriched").fetchone()[0]
        r["row_counts"]={"tables":counts,"view":view_count}
        empty=relation_names=={x.split('.')[1] for x in RELATIONS} and not any(counts.values()) and view_count==0
        add(r,"DATA-EMPTY-001","integrity","All five base tables and view remain empty","PASS" if empty else "FAIL",0,r["row_counts"])
        r["database_size_bytes"]=admin.execute("SELECT pg_database_size(current_database())").fetchone()[0]
        r["source_hashes_after"]=source_hashes(); hashesok=r["source_hashes_before"]==expected==r["source_hashes_after"]
        add(r,"DATA-HASH-001","integrity","DATA-05 hashes unchanged and match baseline","PASS" if hashesok else "FAIL",expected,r["source_hashes_after"])
        ignored=subprocess.run(["git","check-ignore","--quiet","database/.env.local"],cwd=ROOT).returncode==0
        tracked=subprocess.run(["git","ls-files","--error-unmatch","database/.env.local"],cwd=ROOT,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
        add(r,"SEC-ENV-001","credential_protection",".env.local ignored and untracked","PASS" if ignored and not tracked else "FAIL",{"ignored":True,"tracked":False},{"ignored":ignored,"tracked":tracked})
        distinct=env["DATABASE_INGESTION_URL"]!=env["DATABASE_READONLY_URL"]
        add(r,"SEC-ENV-002","credential_protection","Application connection strings are distinct","PASS" if distinct else "FAIL",True,distinct)
        r["credentials_recorded"]=False
    except Exception as exc:
        safe_message = str(exc) if isinstance(exc, RuntimeError) else "Details suppressed; inspect check IDs and SQLSTATE without exposing credentials."
        safe_message = re.sub(r"(?i)postgres(?:ql)?://[^\s'\"]+", "[REDACTED CONNECTION]", safe_message)
        safe_message = re.sub(r"(?i)(password\s*[=:]\s*)\S+", r"\1[REDACTED]", safe_message)
        r["failure"]={"exception_type":type(exc).__name__,"sqlstate":getattr(exc,"sqlstate",None),"message":safe_message[:300]}
        add(r,"RUN-001","execution","Validation completed","FAIL","no unhandled exception",r["failure"])
    finally:
        for conn in (dash,ing,admin):
            if conn:
                try: conn.close()
                except Exception: pass
    r["summary"]={s:sum(c["status"]==s for c in r["checks"]) for s in ("PASS","FAIL","WARNING","NOT_RUN")}
    r["summary"]["total_checks"]=len(r["checks"])
    r["final_status"]="DONE" if not r["summary"]["FAIL"] and r["data_api"]["status"]=="PASS" else "IN_PROGRESS"
    REPORT.parent.mkdir(parents=True,exist_ok=True)
    REPORT.write_text(json.dumps(r,ensure_ascii=False,indent=2,allow_nan=False)+"\n",encoding="utf-8")
    print(f"Security validation: {r['summary']['PASS']} PASS, {r['summary']['FAIL']} FAIL, {r['summary']['WARNING']} WARNING, {r['summary']['NOT_RUN']} NOT_RUN")
    print(f"Final status: {r['final_status']}; report: outputs/statistics/database_security_validation.json")
    return 0 if not r["summary"]["FAIL"] else 1

if __name__=="__main__": raise SystemExit(main())
