import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { checkServerIdentity, createSecureContext } from "node:tls";
import {
  ApplicationEnvironmentError,
  EXPECTED_POOLER_HOST,
  validateApplicationEnvironment,
} from "../src/lib/env";
import {
  closeDatabase,
  createVerifiedTlsOptions,
  getDatabase,
  serializeDatabaseValue,
} from "../src/lib/db/client";

type Status = "PASS" | "FAIL" | "WARNING" | "NOT_RUN";
type Check = {
  check_id: string;
  name: string;
  status: Status;
  expected: unknown;
  actual: unknown;
  detail?: string;
};
type CountRow = { relation_name: string; row_count: bigint };

const projectRoot = path.resolve(process.cwd(), "..");
const reportPath = path.resolve(
  projectRoot,
  "outputs/statistics/backend_database_connection_validation.json",
);
const sourceFiles = {
  raw_workbook: "data/raw/coffee_shop_sales.xlsx",
  cleaned_intermediate:
    "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
  enriched_intermediate:
    "data/processed/coffee_shop_sales_enriched_intermediate.csv",
  final_dataset: "data/processed/coffee_shop_sales_cleaned.csv",
};
const relationNames = [
  "analytics.dim_products",
  "analytics.dim_stores",
  "analytics.dim_date",
  "analytics.dim_time",
  "analytics.fact_transactions",
  "analytics.v_transactions_enriched",
] as const;
const checks: Check[] = [];
let validationStage = "load application environment";

function record(
  check_id: string,
  name: string,
  passed: boolean,
  expected: unknown,
  actual: unknown,
  detail?: string,
) {
  checks.push({
    check_id,
    name,
    status: passed ? "PASS" : "FAIL",
    expected,
    actual,
    ...(detail ? { detail } : {}),
  });
}

function recordStatus(
  check_id: string,
  name: string,
  status: Status,
  expected: unknown,
  actual: unknown,
  detail?: string,
) {
  checks.push({
    check_id,
    name,
    status,
    expected,
    actual,
    ...(detail ? { detail } : {}),
  });
}

function countsByStatus() {
  return checks.reduce(
    (summary, check) => {
      summary[check.status] += 1;
      return summary;
    },
    { PASS: 0, FAIL: 0, WARNING: 0, NOT_RUN: 0 },
  );
}

async function hashSources() {
  const entries = await Promise.all(
    Object.entries(sourceFiles).map(async ([name, relativePath]) => {
      const content = await readFile(path.resolve(projectRoot, relativePath));
      return [name, createHash("sha256").update(content).digest("hex")] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<keyof typeof sourceFiles, string>;
}

async function loadJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(
    await readFile(path.resolve(projectRoot, relativePath), "utf8"),
  ) as T;
}

function checkValidationCase(
  check_id: string,
  name: string,
  passed: boolean,
  expected: string,
  actual: string,
) {
  record(check_id, name, passed, expected, actual);
}

async function runIsolatedEnvironmentChecks() {
  const validFixture = {
    DATABASE_READONLY_URL:
      `postgresql://maven_dashboard_login.fixture-project:fixture-only@${EXPECTED_POOLER_HOST}:5432/postgres?sslmode=verify-full`,
    DATABASE_SSLROOTCERT: "../database/certs/prod-ca-2021.crt",
  };
  const cases: Array<{
    id: string;
    input: Record<string, string | undefined>;
    shouldPass: boolean;
  }> = [
    { id: "ENV-VALID-001", input: validFixture, shouldPass: true },
    {
      id: "ENV-MISSING-001",
      input: { DATABASE_SSLROOTCERT: validFixture.DATABASE_SSLROOTCERT },
      shouldPass: false,
    },
    {
      id: "ENV-URI-001",
      input: { ...validFixture, DATABASE_READONLY_URL: "not-a-postgres-uri" },
      shouldPass: false,
    },
    {
      id: "ENV-SCHEME-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          "postgresql:",
          "https:",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-ROLE-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          "maven_dashboard_login",
          "postgres",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-HOST-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          EXPECTED_POOLER_HOST,
          "incorrect.example.test",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-PORT-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          ":5432/",
          ":5433/",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-DATABASE-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          "/postgres?",
          "/other?",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-TLS-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: validFixture.DATABASE_READONLY_URL.replace(
          "verify-full",
          "require",
        ),
      },
      shouldPass: false,
    },
    {
      id: "ENV-TLS-DUPLICATE-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: `${validFixture.DATABASE_READONLY_URL}&sslmode=require`,
      },
      shouldPass: false,
    },
    {
      id: "ENV-TLS-OVERRIDE-001",
      input: {
        ...validFixture,
        DATABASE_READONLY_URL: `${validFixture.DATABASE_READONLY_URL}&sslrootcert=system`,
      },
      shouldPass: false,
    },
    {
      id: "ENV-CA-MISSING-001",
      input: {
        ...validFixture,
        DATABASE_SSLROOTCERT: "../database/certs/no-such-ca.crt",
      },
      shouldPass: false,
    },
    {
      id: "ENV-CA-INVALID-001",
      input: { ...validFixture, DATABASE_SSLROOTCERT: ".env.example" },
      shouldPass: false,
    },
    {
      id: "ENV-CA-ABSOLUTE-001",
      input: {
        ...validFixture,
        DATABASE_SSLROOTCERT: path.resolve(
          projectRoot,
          "database/certs/prod-ca-2021.crt",
        ),
      },
      shouldPass: false,
    },
  ];

  for (const testCase of cases) {
    let accepted = false;
    try {
      await validateApplicationEnvironment(testCase.input, process.cwd());
      accepted = true;
    } catch (error) {
      if (!(error instanceof ApplicationEnvironmentError)) throw error;
    }

    const passed = accepted === testCase.shouldPass;
    checkValidationCase(
      testCase.id,
      "Isolated application environment validation",
      passed,
      testCase.shouldPass ? "accepted" : "rejected safely",
      accepted ? "accepted" : "rejected safely",
    );
  }
}

async function readDatabaseSnapshot() {
  console.log("Checking live relation counts and reconciliation metrics...");
  const database = await getDatabase();
  const countRows = (await database`
    SELECT 'dim_products'::text AS relation_name, COUNT(*) AS row_count FROM analytics.dim_products
    UNION ALL SELECT 'dim_stores', COUNT(*) FROM analytics.dim_stores
    UNION ALL SELECT 'dim_date', COUNT(*) FROM analytics.dim_date
    UNION ALL SELECT 'dim_time', COUNT(*) FROM analytics.dim_time
    UNION ALL SELECT 'fact_transactions', COUNT(*) FROM analytics.fact_transactions
    UNION ALL SELECT 'v_transactions_enriched', COUNT(*) FROM analytics.v_transactions_enriched
  `) as unknown as CountRow[];
  const counts = Object.fromEntries(
    countRows.map((row) => [row.relation_name, row.row_count.toString()]),
  );
  const [metrics] = await database`
    SELECT
      COUNT(*) AS total_transactions,
      COUNT(DISTINCT transaction_id) AS distinct_transaction_ids,
      SUM(transaction_qty) AS total_quantity,
      SUM(revenue) AS total_revenue,
      MIN(transaction_date) AS date_min,
      MAX(transaction_date) AS date_max
    FROM analytics.fact_transactions
  `;
  const [databaseSize] = await database`
    SELECT pg_database_size(current_database()) AS database_size_bytes
  `;

  return {
    counts,
    total_transactions: metrics.total_transactions.toString(),
    distinct_transaction_ids: metrics.distinct_transaction_ids.toString(),
    total_quantity: metrics.total_quantity.toString(),
    total_revenue: metrics.total_revenue as string,
    date_min: metrics.date_min as string,
    date_max: metrics.date_max as string,
    database_size_bytes: databaseSize.database_size_bytes.toString(),
  };
}

async function main() {
  loadEnvConfig(process.cwd());
  validationStage = "isolated environment validation";
  await runIsolatedEnvironmentChecks();

  validationStage = "hash source datasets";
  const sourceHashesBefore = await hashSources();
  validationStage = "load validated baseline reports";
  const dataBaseline = await loadJson<{
    counts: Record<string, number>;
    distinct_transaction_ids: number;
    total_quantity: number;
    total_revenue: string;
    date_min: string;
    date_max: string;
  }>("outputs/statistics/database_data_reconciliation.json");
  const dataValidation = await loadJson<{
    source_hashes_before: Record<string, string>;
    source_hashes_after: Record<string, string>;
  }>("outputs/statistics/final_data_validation.json");
  const recordedSourceHashReferences =
    dataValidation.source_hashes_after ?? dataValidation.source_hashes_before;
  const sourceHashReferences: Record<string, string> = {
    ...recordedSourceHashReferences,
    // DATA-05 exported the final CSV byte-identically from the enriched CSV.
    final_dataset:
      recordedSourceHashReferences.final_dataset ??
      recordedSourceHashReferences.enriched_intermediate,
  };

  validationStage = "validate application environment and certificate";
  const environment = await validateApplicationEnvironment(process.env);
  record(
    "ENV-PROJECT-001",
    "Application environment matches the approved read-only target",
    environment.databaseUser.startsWith("maven_dashboard_login.") &&
      environment.databaseHost === EXPECTED_POOLER_HOST &&
      environment.databasePort === 5432 &&
      environment.databaseName === "postgres",
    {
      role: "maven_dashboard_login.<project-ref>",
      host_matches_approved_pooler: true,
      port: 5432,
      database: "postgres",
      sslmode: "verify-full",
      certificate_readable_and_valid: true,
    },
    {
      role: "maven_dashboard_login",
      host_matches_approved_pooler:
        environment.databaseHost === EXPECTED_POOLER_HOST,
      port: environment.databasePort,
      database: environment.databaseName,
      sslmode: "verify-full",
      certificate_readable_and_valid: true,
    },
  );

  const tlsOptions = createVerifiedTlsOptions(environment);
  let tlsContextValid = false;
  try {
    createSecureContext(tlsOptions);
    tlsContextValid =
      tlsOptions.rejectUnauthorized === true &&
      tlsOptions.servername === environment.databaseHost &&
      tlsOptions.minVersion === "TLSv1.2";
  } catch {
    tlsContextValid = false;
  }
  record(
    "TLS-CONFIG-001",
    "TLS context uses the configured CA and enforces hostname/certificate checks",
    tlsContextValid,
    {
      rejectUnauthorized: true,
      servername: environment.databaseHost,
      minVersion: "TLSv1.2",
    },
    {
      rejectUnauthorized: tlsOptions.rejectUnauthorized,
      servername_matches_approved_host:
        tlsOptions.servername === EXPECTED_POOLER_HOST,
      minVersion: tlsOptions.minVersion,
      ca_certificate_loaded: true,
    },
  );

  const identityMismatch = checkServerIdentity(
    "incorrect.example.test",
    {
      subject: { CN: "localhost" },
      subjectaltname: "DNS:localhost",
    } as never,
  );
  record(
    "TLS-HOSTNAME-NEGATIVE-001",
    "Node TLS hostname verifier rejects a mismatched peer name",
    identityMismatch instanceof Error,
    "hostname mismatch rejected",
    identityMismatch instanceof Error ? "rejected" : "accepted",
    "Controlled certificate metadata test; no network connection was made.",
  );

  const serializationSample = serializeDatabaseValue({
    transaction_id: BigInt("9223372036854775807"),
    transaction_count: BigInt("149116"),
    revenue: "698812.33",
    transaction_date: "2023-06-30",
    transaction_time: "17:00:01",
    absent: null,
  });
  const serialized = JSON.stringify(serializationSample);
  record(
    "SERIALIZATION-001",
    "JSON serialization preserves PostgreSQL integer and monetary precision",
    serialized.includes('"transaction_id":"9223372036854775807"') &&
      serialized.includes('"transaction_count":"149116"') &&
      serialized.includes('"revenue":"698812.33"') &&
      serialized.includes('"absent":null'),
    "BIGINT/COUNT/Numeric values remain exact strings; NULL remains null",
    serialized,
  );

  validationStage = "authenticate read-only database session";
  console.log("Validating live read-only authentication and TLS...");
  const [identity] = await (await getDatabase())`
    SELECT
      current_database() AS database_name,
      current_user AS current_user,
      session_user AS session_user,
      current_setting('server_version_num')::integer AS server_version_num,
      current_setting('transaction_read_only') AS transaction_read_only,
      current_setting('application_name') AS application_name
  `;
  const serverVersionNumber = Number(identity.server_version_num);
  const postgresVersion =
    serverVersionNumber >= 100000
      ? `${Math.floor(serverVersionNumber / 10000)}.${serverVersionNumber % 10000}`
      : `${Math.floor(serverVersionNumber / 10000)}.${Math.floor((serverVersionNumber % 10000) / 100)}.${serverVersionNumber % 100}`;
  record(
    "DB-AUTH-001",
    "Independent application authentication uses the dedicated dashboard login",
    identity.database_name === "postgres" &&
      identity.current_user === "maven_dashboard_login" &&
      identity.session_user === "maven_dashboard_login",
    {
      database: "postgres",
      current_user: "maven_dashboard_login",
      session_user: "maven_dashboard_login",
    },
    {
      database: identity.database_name,
      current_user: identity.current_user,
      session_user: identity.session_user,
    },
  );
  record(
    "DB-VERSION-001",
    "PostgreSQL meets the minimum compatibility version",
    serverVersionNumber >= 150000,
    "PostgreSQL 15 or newer",
    postgresVersion,
  );
  const [tlsStatus] = await (await getDatabase())`
    SELECT ssl, version, cipher, bits
    FROM pg_stat_ssl
    WHERE pid = pg_backend_pid()
  `;
  record(
    "DB-TLS-001",
    "Supabase backend session is encrypted",
    tlsStatus.ssl === true,
    { ssl: true, tls_protocol: "TLSv1.2 or newer" },
    { ssl: tlsStatus.ssl, tls_protocol: tlsStatus.version, cipher_bits: tlsStatus.bits },
    "The successful connection also completed Node TLS CA and hostname verification; pg_stat_ssl is the separate backend-encryption evidence.",
  );

  const [objects] = await (await getDatabase())`
    SELECT
      to_regnamespace('analytics') IS NOT NULL AS analytics_schema_exists,
      to_regclass('analytics.dim_products') IS NOT NULL AS dim_products_exists,
      to_regclass('analytics.dim_stores') IS NOT NULL AS dim_stores_exists,
      to_regclass('analytics.dim_date') IS NOT NULL AS dim_date_exists,
      to_regclass('analytics.dim_time') IS NOT NULL AS dim_time_exists,
      to_regclass('analytics.fact_transactions') IS NOT NULL AS fact_transactions_exists,
      to_regclass('analytics.v_transactions_enriched') IS NOT NULL AS enriched_view_exists
  `;
  const objectsPresent = Object.values(objects).every((value) => value === true);
  record(
    "DB-OBJECTS-001",
    "Approved analytics schema, tables, and enriched view are available",
    objectsPresent,
    "analytics schema, five base tables, and one enriched view exist",
    objects,
  );

  const [schemaPrivileges] = await (await getDatabase())`
    SELECT
      has_schema_privilege(current_user, 'analytics', 'USAGE') AS schema_usage,
      has_schema_privilege(current_user, 'analytics', 'CREATE') AS schema_create
  `;
  const [roleAttributes] = await (await getDatabase())`
    SELECT
      rolcanlogin,
      rolsuper,
      rolcreatedb,
      rolcreaterole,
      rolreplication,
      rolbypassrls
    FROM pg_roles
    WHERE rolname = current_user
  `;
  const [roleMemberships] = await (await getDatabase())`
    SELECT
      pg_has_role(current_user, 'maven_dashboard_reader', 'MEMBER') AS dashboard_reader_member,
      pg_has_role(current_user, 'maven_ingestion', 'MEMBER') AS ingestion_member,
      pg_has_role(current_user, 'maven_ingestion_login', 'MEMBER') AS ingestion_login_member,
      pg_has_role(current_user, 'postgres', 'MEMBER') AS administrator_member
  `;
  const relationPrivileges = (await (await getDatabase())`
    SELECT
      requested.relation_name,
      has_table_privilege(current_user, relation.relid, 'SELECT') AS can_select,
      has_table_privilege(current_user, relation.relid, 'INSERT') AS can_insert,
      has_table_privilege(current_user, relation.relid, 'UPDATE') AS can_update,
      has_table_privilege(current_user, relation.relid, 'DELETE') AS can_delete,
      has_table_privilege(current_user, relation.relid, 'TRUNCATE') AS can_truncate
    FROM (VALUES
      ('analytics.dim_products'),
      ('analytics.dim_stores'),
      ('analytics.dim_date'),
      ('analytics.dim_time'),
      ('analytics.fact_transactions'),
      ('analytics.v_transactions_enriched')
    ) AS requested(relation_name)
    CROSS JOIN LATERAL (SELECT to_regclass(requested.relation_name) AS relid) AS relation
    ORDER BY requested.relation_name
  `) as unknown as Array<{
    relation_name: string;
    can_select: boolean;
    can_insert: boolean;
    can_update: boolean;
    can_delete: boolean;
    can_truncate: boolean;
  }>;
  const privilegesValid =
    schemaPrivileges.schema_usage === true &&
    schemaPrivileges.schema_create === false &&
    roleAttributes?.rolcanlogin === true &&
    roleAttributes?.rolsuper === false &&
    roleAttributes?.rolcreatedb === false &&
    roleAttributes?.rolcreaterole === false &&
    roleAttributes?.rolreplication === false &&
    roleAttributes?.rolbypassrls === false &&
    roleMemberships.dashboard_reader_member === true &&
    roleMemberships.ingestion_member === false &&
    roleMemberships.ingestion_login_member === false &&
    roleMemberships.administrator_member === false &&
    relationPrivileges.length === relationNames.length &&
    relationPrivileges.every(
      (privilege) =>
        privilege.can_select &&
        !privilege.can_insert &&
        !privilege.can_update &&
        !privilege.can_delete &&
        !privilege.can_truncate,
    );
  record(
    "DB-PRIVILEGES-001",
    "Effective role and relation privileges are read-only",
    privilegesValid,
    {
      schema_usage: true,
      schema_create: false,
      approved_select_only_on_six_relations: true,
      non_admin_login: true,
      dashboard_reader_member: true,
      ingestion_or_admin_membership: false,
    },
    {
      schema: schemaPrivileges,
      role_attributes: roleAttributes,
      memberships: roleMemberships,
      relations: relationPrivileges,
    },
  );

  const databaseSnapshotBefore = await readDatabaseSnapshot();
  const baselineCounts = Object.fromEntries(
    Object.entries(dataBaseline.counts).map(([name, count]) => [name, String(count)]),
  );
  const baselineMatches =
    JSON.stringify(databaseSnapshotBefore.counts) ===
      JSON.stringify(baselineCounts) &&
    databaseSnapshotBefore.total_transactions ===
      String(dataBaseline.counts.fact_transactions) &&
    databaseSnapshotBefore.distinct_transaction_ids ===
      String(dataBaseline.distinct_transaction_ids) &&
    databaseSnapshotBefore.total_quantity === String(dataBaseline.total_quantity) &&
    databaseSnapshotBefore.total_revenue === dataBaseline.total_revenue &&
    databaseSnapshotBefore.date_min === dataBaseline.date_min &&
    databaseSnapshotBefore.date_max === dataBaseline.date_max;
  record(
    "DB-BASELINE-001",
    "Historical relation counts and metrics match the validated data reconciliation",
    baselineMatches,
    {
      counts: baselineCounts,
      transactions: String(dataBaseline.counts.fact_transactions),
      distinct_transaction_ids: String(dataBaseline.distinct_transaction_ids),
      quantity: String(dataBaseline.total_quantity),
      revenue: dataBaseline.total_revenue,
      date_min: dataBaseline.date_min,
      date_max: dataBaseline.date_max,
    },
    databaseSnapshotBefore,
    "Expected values were read from the existing database_data_reconciliation.json; actual values came from live SQL.",
  );

  const sourceHashesAfterQueries = await hashSources();
  const sourceHashMatches = Object.keys(sourceFiles).every((key) => {
    const name = key as keyof typeof sourceFiles;
    return (
      sourceHashesBefore[name] === sourceHashesAfterQueries[name] &&
      sourceHashesAfterQueries[name] === sourceHashReferences[name]
    );
  });
  record(
    "DATA-HASH-001",
    "Source datasets retain their DATA-05 SHA-256 values",
    sourceHashMatches,
    sourceHashReferences,
    sourceHashesAfterQueries,
  );

  const databaseSnapshotAfter = await readDatabaseSnapshot();
  const databaseStateUnchanged =
    JSON.stringify(databaseSnapshotBefore.counts) ===
      JSON.stringify(databaseSnapshotAfter.counts) &&
    databaseSnapshotBefore.total_transactions ===
      databaseSnapshotAfter.total_transactions &&
    databaseSnapshotBefore.total_quantity ===
      databaseSnapshotAfter.total_quantity &&
    databaseSnapshotBefore.total_revenue === databaseSnapshotAfter.total_revenue;
  record(
    "DB-STATE-001",
    "Read-only validation did not change historical database records",
    databaseStateUnchanged,
    {
      counts: databaseSnapshotBefore.counts,
      quantity: databaseSnapshotBefore.total_quantity,
      revenue: databaseSnapshotBefore.total_revenue,
    },
    {
      counts: databaseSnapshotAfter.counts,
      quantity: databaseSnapshotAfter.total_quantity,
      revenue: databaseSnapshotAfter.total_revenue,
    },
  );

  await writeReport({
    task: "BE-02",
    status: countsByStatus().FAIL === 0 && countsByStatus().NOT_RUN === 0 ? "PASSED" : "FAILED",
    checked_at_utc: new Date().toISOString(),
    scope: [
      "application environment validation",
      "read-only Postgres.js connection with explicit CA and hostname verification",
      "effective dashboard role privileges",
      "historical relation/KPI reconciliation",
      "source dataset integrity",
    ],
    target: {
      connection_method: "Supabase Session Pooler",
      database: identity.database_name,
      port: environment.databasePort,
      host_matches_approved_pooler:
        environment.databaseHost === EXPECTED_POOLER_HOST,
      authenticated_role: identity.current_user,
      sslmode: "verify-full",
      ca_certificate_loaded: true,
      client_hostname_verification: "Node TLS servername with rejectUnauthorized=true",
      backend_tls: tlsStatus.ssl,
      tls_protocol: tlsStatus.version,
      connection_string_recorded: false,
    },
    postgresql: {
      version: postgresVersion,
      server_version_num: serverVersionNumber,
      current_database: identity.database_name,
      current_user: identity.current_user,
      session_user: identity.session_user,
      transaction_read_only: identity.transaction_read_only,
      read_only_enforcement:
        "The dashboard role's effective PostgreSQL grants are SELECT-only; transaction_read_only is reported as session metadata, not used as the authorization control.",
    },
    connection_pool: {
      maximum_connections: 3,
      connect_timeout_seconds: 15,
      idle_timeout_seconds: 20,
      maximum_lifetime_seconds: 1800,
      prepared_statements: false,
    },
    relation_counts: databaseSnapshotAfter.counts,
    historical_metrics: {
      transactions: databaseSnapshotAfter.total_transactions,
      distinct_transaction_ids: databaseSnapshotAfter.distinct_transaction_ids,
      quantity: databaseSnapshotAfter.total_quantity,
      revenue_usd: databaseSnapshotAfter.total_revenue,
      date_min: databaseSnapshotAfter.date_min,
      date_max: databaseSnapshotAfter.date_max,
    },
    database_size_bytes: databaseSnapshotAfter.database_size_bytes,
    effective_privileges: {
      schema: schemaPrivileges,
      role_attributes: roleAttributes,
      memberships: roleMemberships,
      relations: relationPrivileges,
    },
    source_hashes_before: sourceHashesBefore,
    source_hashes_after: sourceHashesAfterQueries,
    database_state_changed: !databaseStateUnchanged,
    credential_values_recorded: false,
    checks,
    summary: { ...countsByStatus(), total: checks.length },
  });
}

async function writeReport(report: Record<string, unknown>) {
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

main()
  .then(async () => {
    const summary = countsByStatus();
    const passed = summary.FAIL === 0 && summary.NOT_RUN === 0;
    console.log(
      JSON.stringify({
        status: passed ? "PASSED" : "FAILED",
        summary: { ...summary, total: checks.length },
        report: path.relative(process.cwd(), reportPath),
      }),
    );
    await closeDatabase();
    if (!passed) process.exitCode = 1;
  })
  .catch(async (error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error &&
      typeof error.code === "string" && /^[A-Z0-9_]{2,32}$/.test(error.code)
        ? error.code
        : null;
    recordStatus(
      "DB-CONNECTION-001",
      "Read-only database connection validation completed",
      "FAIL",
      "connection and all read-only checks passed",
      "validation failed; sensitive error detail withheld",
    );
    await writeReport({
      task: "BE-02",
      status: "FAILED",
      checked_at_utc: new Date().toISOString(),
      failure_stage: validationStage,
      failure_type:
        error instanceof ApplicationEnvironmentError
          ? "ApplicationEnvironmentError"
          : error instanceof Error
            ? error.name
            : "UnknownError",
      sanitized_failure_reason:
        error instanceof ApplicationEnvironmentError
          ? error.message
          : undefined,
      sanitized_failure_code: code,
      credential_values_recorded: false,
      database_state_changed: false,
      checks,
      summary: { ...countsByStatus(), total: checks.length },
    });
    console.error(
      error instanceof ApplicationEnvironmentError
        ? `BE-02 configuration validation failed: ${error.message}`
        : `BE-02 database validation failed at ${validationStage}; sensitive details withheld.`,
    );
    try {
      await closeDatabase();
    } catch {
      // Keep cleanup diagnostics free of connection details.
    }
    process.exitCode = 1;
  });
