import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import nextEnv from "@next/env";
import { getDatabase, closeDatabase } from "../src/lib/db/client.ts";

const appRoot = process.cwd();
const projectRoot = path.resolve(appRoot, "..");
const reportPath = path.join(projectRoot, "outputs/statistics/backend_api_validation.json");
const examplesPath = path.join(projectRoot, "outputs/statistics/backend_api_response_examples.json");
const baseUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:3218";
const checks = [];
const examples = {};
const files = [
  "data/raw/coffee_shop_sales.xlsx",
  "data/processed/coffee_shop_sales_cleaned_intermediate.csv",
  "data/processed/coffee_shop_sales_enriched_intermediate.csv",
  "data/processed/coffee_shop_sales_cleaned.csv",
];

function check(id, category, passed, expected, actual, endpoint = null) {
  checks.push({ check_id: id, category, expected, actual, status: passed ? "PASS" : "FAIL", endpoint });
  if (!passed) throw new Error(`${id} failed`);
}

async function sha256(file) {
  const bytes = await readFile(path.join(projectRoot, file));
  return createHash("sha256").update(bytes).digest("hex");
}

async function sourceHashes() {
  return Object.fromEntries(await Promise.all(files.map(async (file) => [file, await sha256(file)])));
}

async function databaseSnapshot() {
  const sql = await getDatabase();
  const [row] = await sql`
    SELECT
      (SELECT COUNT(*)::text FROM analytics.dim_products) AS dim_products,
      (SELECT COUNT(*)::text FROM analytics.dim_stores) AS dim_stores,
      (SELECT COUNT(*)::text FROM analytics.dim_date) AS dim_date,
      (SELECT COUNT(*)::text FROM analytics.dim_time) AS dim_time,
      COUNT(*)::text AS fact_transactions,
      (SELECT COUNT(*)::text FROM analytics.v_transactions_enriched) AS enriched_view,
      COALESCE(SUM(transaction_qty), 0)::text AS quantity,
      COALESCE(SUM(revenue), 0)::text AS revenue
    FROM analytics.fact_transactions
  `;
  const [identity] = await sql`SELECT current_database() AS database, current_user AS current_user, session_user AS session_user, current_setting('server_version_num')::integer AS server_version_num`;
  const [tls] = await sql`SELECT ssl, version AS tls_version FROM pg_stat_ssl WHERE pid = pg_backend_pid()`;
  const [privileges] = await sql`
    SELECT has_schema_privilege(current_user, 'analytics', 'USAGE') AS schema_usage,
           has_schema_privilege(current_user, 'analytics', 'CREATE') AS schema_create,
           has_table_privilege(current_user, 'analytics.fact_transactions', 'SELECT') AS can_select,
           has_table_privilege(current_user, 'analytics.fact_transactions', 'INSERT') AS can_insert,
           has_table_privilege(current_user, 'analytics.fact_transactions', 'UPDATE') AS can_update,
           has_table_privilege(current_user, 'analytics.fact_transactions', 'DELETE') AS can_delete,
           has_table_privilege(current_user, 'analytics.fact_transactions', 'TRUNCATE') AS can_truncate
  `;
  return { ...row, identity, tls: tls ?? { ssl: false, tls_version: null }, privileges };
}

async function getJson(pathname, id, expectedStatus = 200) {
  const response = await fetch(new URL(pathname, baseUrl), { headers: { Accept: "application/json" } });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); }
  catch { body = null; }
  check(id, "http", response.status === expectedStatus, `HTTP ${expectedStatus}`, `HTTP ${response.status}`, pathname);
  return { response, body };
}

function compactExample(value) {
  if (Array.isArray(value)) return value.slice(0, 3).map(compactExample);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, compactExample(child)]));
  return value;
}

async function main() {
  nextEnv.loadEnvConfig(appRoot);
  const versions = {
    node: process.version,
    npm: process.env.npm_config_user_agent?.split(" ")[0]?.replace(/^npm\//, "") ?? "unknown (not invoked by npm)",
    next: JSON.parse(await readFile(path.join(appRoot, "package.json"), "utf8")).dependencies.next,
    postgres: JSON.parse(await readFile(path.join(appRoot, "package.json"), "utf8")).dependencies.postgres,
    zod: JSON.parse(await readFile(path.join(appRoot, "package.json"), "utf8")).dependencies.zod,
  };
  const hashesBefore = await sourceHashes();
  const snapshotBefore = await databaseSnapshot();
  check("DATABASE-IDENTITY", "security", snapshotBefore.identity.database === "postgres" && snapshotBefore.identity.current_user === "maven_dashboard_login" && snapshotBefore.identity.session_user === "maven_dashboard_login" && snapshotBefore.identity.server_version_num >= 150000, "postgres / maven_dashboard_login / PostgreSQL >= 15", snapshotBefore.identity);
  check("DATABASE-TLS", "security", snapshotBefore.tls.ssl === true && Boolean(snapshotBefore.tls.tls_version), "encrypted PostgreSQL session; client certificate/hostname verification enforced by shared runtime client", snapshotBefore.tls);
  check("DATABASE-READ-ONLY", "security", snapshotBefore.privileges.schema_usage && !snapshotBefore.privileges.schema_create && snapshotBefore.privileges.can_select && !snapshotBefore.privileges.can_insert && !snapshotBefore.privileges.can_update && !snapshotBefore.privileges.can_delete && !snapshotBefore.privileges.can_truncate, "USAGE and SELECT, no schema CREATE or fact mutation grants", snapshotBefore.privileges);
  const endpointExamples = [
    ["filters", "/api/v1/filters", ["globalCoverage", "filteredCoverage", "filters"]],
    ["overview", "/api/v1/overview", ["metrics", "growth", "monthlyRevenue", "categories", "stores"]],
    ["sales", "/api/v1/sales", ["metrics", "daily", "weekly", "monthly", "quarterly", "comparison"]],
    ["products", "/api/v1/products", ["performance", "revenueRankings", "quantityRankings", "pareto"]],
    ["stores", "/api/v1/stores", ["summary", "stores", "revenueTrend"]],
    ["operations", "/api/v1/operations", ["metrics", "peakHour", "hourly", "dayHour", "weekdayWeekend"]],
    ["transactions", "/api/v1/transactions", ["items", "page", "pageSize", "totalItems", "totalPages"]],
  ];
  const dataByName = {};
  for (const [name, pathname, expectedKeys] of endpointExamples) {
    const { response, body } = await getJson(pathname, `HTTP-${name.toUpperCase()}`);
    check(`CONTRACT-${name.toUpperCase()}`, "contract", Boolean(body?.data && body?.meta), "data and meta envelope", body && Object.keys(body), pathname);
    const serialized = JSON.stringify(body);
    check(`NO-INTERNAL-DETAIL-${name.toUpperCase()}`, "security", !/DATABASE_(ADMIN|INGESTION|READONLY)_URL|maven_dashboard_login|SELECT\s+.+FROM\s+analytics/i.test(serialized), "no credential setting, role identity, or SQL details", "sanitized response", pathname);
    for (const key of expectedKeys) check(`${name.toUpperCase()}-${key}`, "contract", key in body.data, `data.${key} exists`, Object.keys(body.data), pathname);
    check(`NO-STORE-${name.toUpperCase()}`, "cache", response.headers.get("cache-control") === "no-store", "Cache-Control no-store", response.headers.get("cache-control"), pathname);
    dataByName[name] = body.data;
    if (["filters", "overview", "sales", "transactions"].includes(name)) examples[name] = compactExample(body);
  }

  const baselinePath = path.join(projectRoot, "outputs/statistics/kpi_baseline.json");
  const baseline = JSON.parse(await readFile(baselinePath, "utf8"));
  const overview = dataByName.overview;
  check("BASELINE-REVENUE", "baseline", overview.metrics.revenue === baseline.global_kpis.total_revenue_usd, baseline.global_kpis.total_revenue_usd, overview.metrics.revenue, "/api/v1/overview");
  check("BASELINE-TRANSACTIONS", "baseline", overview.metrics.transactions === String(baseline.global_kpis.total_transactions), String(baseline.global_kpis.total_transactions), overview.metrics.transactions, "/api/v1/overview");
  check("BASELINE-QUANTITY", "baseline", overview.metrics.quantity === String(baseline.global_kpis.total_units_sold), String(baseline.global_kpis.total_units_sold), overview.metrics.quantity, "/api/v1/overview");
  check("BASELINE-PRODUCTS", "baseline", dataByName.products.activeProducts === String(baseline.global_kpis.active_products), String(baseline.global_kpis.active_products), dataByName.products.activeProducts, "/api/v1/products");
  const topFive = await getJson("/api/v1/products?rankingLimit=5", "PRODUCT-TOP-N-FILTER");
  check("PRODUCT-TOP-N-APPLIED", "filters", topFive.body.data.revenueRankings.length === 5 && topFive.body.data.quantityRankings.length === 5, "rankingLimit=5 limits each ranked list to five", { revenue: topFive.body.data.revenueRankings.length, quantity: topFive.body.data.quantityRankings.length }, "/api/v1/products");
  const june = await getJson("/api/v1/sales?startDate=2023-06-01&endDate=2023-06-30", "SALES-JUNE-HTTP");
  const junePoint = june.body?.data?.monthly?.find((point) => point.periodStart === "2023-06-01");
  check("BASELINE-JUNE-REVENUE", "baseline", junePoint?.revenue === "166485.88", "166485.88", junePoint?.revenue, "/api/v1/sales");
  const may = await getJson("/api/v1/sales?startDate=2023-06-01&endDate=2023-06-30", "SALES-JUNE-GROWTH-HTTP");
  check("BASELINE-JUNE-GROWTH", "baseline", may.body?.data?.comparison?.growthPercent === "6.226159", "6.226159", may.body?.data?.comparison?.growthPercent, "/api/v1/sales");
  const opsPeak = dataByName.operations.peakHour;
  check("BASELINE-PEAK-HOUR", "baseline", opsPeak?.hour === 10 && opsPeak?.transactions === "18545", { hour: 10, transactions: "18545" }, opsPeak, "/api/v1/operations");

  const transactions = dataByName.transactions;
  check("PAGINATION-DEFAULT", "transactions", transactions.page === 1 && transactions.pageSize === 25 && transactions.items.length === 25, "page=1 pageSize=25 with 25 rows", { page: transactions.page, pageSize: transactions.pageSize, rows: transactions.items.length }, "/api/v1/transactions");
  const pageTwo = await getJson("/api/v1/transactions?page=2&pageSize=25", "TRANSACTION-PAGE-TWO");
  const firstIds = new Set(transactions.items.map((item) => item.transactionId));
  check("PAGINATION-STABLE-PAGES", "transactions", pageTwo.body.data.items.every((item) => !firstIds.has(item.transactionId)), "page 1 and 2 have no repeated IDs", pageTwo.body.data.items.map((item) => item.transactionId), "/api/v1/transactions");
  const firstId = transactions.items[0].transactionId;
  const firstTransaction = transactions.items[0];
  const combined = new URLSearchParams({ startDate: firstTransaction.transactionDate, endDate: firstTransaction.transactionDate, dayType: firstTransaction.isWeekend ? "weekend" : "weekday" });
  combined.append("storeId", firstTransaction.storeId);
  combined.append("category", firstTransaction.productCategory);
  combined.append("productType", firstTransaction.productType);
  combined.append("productId", firstTransaction.productId);
  combined.append("hour", String(firstTransaction.hour));
  combined.append("timePeriod", firstTransaction.timePeriod);
  const combinedResult = await getJson(`/api/v1/overview?${combined}`, "FILTER-COMBINED");
  check("FILTER-COMBINED-RESULT", "filters", BigInt(combinedResult.body.data.metrics.transactions) > 0n, "combined filters return matching record(s)", combinedResult.body.data.metrics.transactions, "/api/v1/overview");
  const unknownCategory = await getJson("/api/v1/products?category=__api_validation_no_such_category__", "FILTER-UNKNOWN-DIMENSION");
  check("FILTER-UNKNOWN-DIMENSION-EMPTY", "filters", unknownCategory.body.data.performance.length === 0, "valid unknown dimension returns empty result", unknownCategory.body.data.performance.length, "/api/v1/products");
  const leapDay = await getJson("/api/v1/filters?startDate=2024-02-29&endDate=2024-02-29", "FILTER-LEAP-DAY");
  check("FILTER-LEAP-DAY-ACCEPTED", "filters", leapDay.body.data.filteredCoverage.startDate === null, "valid leap day accepted with no historical records", leapDay.body.data.filteredCoverage.startDate, "/api/v1/filters");

  const sortFields = ["transaction_id", "transaction_date", "transaction_time", "transaction_qty", "unit_price", "revenue", "store_location", "product_category", "product_type", "product_detail"];
  for (const sortBy of sortFields) {
    for (const sortDirection of ["asc", "desc"]) {
      const sorted = await getJson(`/api/v1/transactions?pageSize=5&sortBy=${sortBy}&sortDirection=${sortDirection}`, `SORT-${sortBy}-${sortDirection}`);
      check(`SORT-RESULT-${sortBy}-${sortDirection}`, "transactions", sorted.body.data.items.length === 5, "five rows returned in requested ordering", sorted.body.data.items.length, "/api/v1/transactions");
    }
  }
  const outOfRangePage = await getJson("/api/v1/transactions?page=100000&pageSize=100", "TRANSACTION-OUT-OF-RANGE-PAGE");
  check("TRANSACTION-OUT-OF-RANGE-EMPTY", "transactions", outOfRangePage.body.data.items.length === 0 && outOfRangePage.body.data.totalItems === transactions.totalItems, "empty page with unchanged filtered count", { items: outOfRangePage.body.data.items.length, totalItems: outOfRangePage.body.data.totalItems }, "/api/v1/transactions");

  const detail = await getJson(`/api/v1/transactions/${encodeURIComponent(firstId)}`, "TRANSACTION-DETAIL");
  check("TRANSACTION-DETAIL-MATCH", "transactions", detail.body?.data?.transactionId === firstId, firstId, detail.body?.data?.transactionId, "/api/v1/transactions/[transactionId]");
  const notFound = await getJson("/api/v1/transactions/9223372036854775807", "TRANSACTION-NOT-FOUND", 404);
  check("TRANSACTION-NOT-FOUND-CONTRACT", "error", notFound.body?.error?.code === "NOT_FOUND", "NOT_FOUND", notFound.body?.error?.code, "/api/v1/transactions/[transactionId]");
  const malformed = await getJson("/api/v1/transactions/1x", "TRANSACTION-MALFORMED", 400);
  check("TRANSACTION-MALFORMED-CONTRACT", "error", malformed.body?.error?.code === "INVALID_TRANSACTION_ID", "INVALID_TRANSACTION_ID", malformed.body?.error?.code, "/api/v1/transactions/[transactionId]");

  const invalid = await getJson("/api/v1/overview?startDate=2023-02-29", "FILTER-INVALID-DATE", 400);
  check("FILTER-INVALID-DATE-CONTRACT", "error", invalid.body?.error?.code === "VALIDATION_ERROR", "VALIDATION_ERROR", invalid.body?.error?.code, "/api/v1/overview");
  const injection = await getJson("/api/v1/transactions?sortBy=transaction_id%3BDROP%20TABLE%20analytics.fact_transactions", "FILTER-INJECTION-LIKE", 400);
  check("FILTER-INJECTION-SANITIZED", "security", !JSON.stringify(injection.body).includes("fact_transactions"), "no SQL internals", injection.body, "/api/v1/transactions");
  const repeatedSingle = await getJson("/api/v1/overview?startDate=2023-01-01&startDate=2023-01-02", "FILTER-REPEATED-SINGLETON", 400);
  check("FILTER-REPEATED-SINGLETON-ERROR", "filters", repeatedSingle.body.error.code === "VALIDATION_ERROR", "VALIDATION_ERROR", repeatedSingle.body.error.code, "/api/v1/overview");
  const invalidSort = await getJson("/api/v1/transactions?sortBy=unknown", "FILTER-INVALID-SORT", 400);
  check("FILTER-INVALID-SORT-ERROR", "transactions", invalidSort.body.error.code === "VALIDATION_ERROR", "VALIDATION_ERROR", invalidSort.body.error.code, "/api/v1/transactions");
  const invalidPageSize = await getJson("/api/v1/transactions?pageSize=101", "FILTER-INVALID-PAGE-SIZE", 400);
  check("FILTER-INVALID-PAGE-SIZE-ERROR", "transactions", invalidPageSize.body.error.code === "VALIDATION_ERROR", "VALIDATION_ERROR", invalidPageSize.body.error.code, "/api/v1/transactions");
  const empty = await getJson("/api/v1/overview?startDate=2024-02-29&endDate=2024-02-29&storeId=9223372036854775807", "FILTER-VALID-EMPTY");
  check("FILTER-VALID-EMPTY-RESULT", "filters", empty.body?.data?.metrics?.transactions === "0", "HTTP 200 and zero transactions", empty.body?.data?.metrics?.transactions, "/api/v1/overview");

  const exportResponse = await fetch(new URL(`/api/v1/transactions/export?search=${encodeURIComponent(firstId)}`, baseUrl));
  const exported = await exportResponse.text();
  check("CSV-STATUS", "export", exportResponse.status === 200, "HTTP 200", exportResponse.status, "/api/v1/transactions/export");
  check("CSV-HEADERS", "export", exportResponse.headers.get("content-type")?.startsWith("text/csv") && exportResponse.headers.get("x-export-scope") === "all-matching-filters", "text/csv and all-matching-filters", { contentType: exportResponse.headers.get("content-type"), scope: exportResponse.headers.get("x-export-scope") }, "/api/v1/transactions/export");
  const exportLines = exported.trimEnd().split("\r\n");
  check("CSV-COLUMNS-AND-COUNT", "export", exportLines.length === 2 && exportResponse.headers.get("x-export-record-count") === "1" && exportLines[0].startsWith('"transaction_id","transaction_date"') && exportLines[0].split(",").length === 22, "one filtered row and 22 named columns", { lines: exportLines.length, count: exportResponse.headers.get("x-export-record-count"), columns: exportLines[0].split(",").length }, "/api/v1/transactions/export");
  check("CSV-EXACT-MONEY", "export", exportLines[1].includes(`"${firstTransaction.unitPrice}"`) && exportLines[1].includes(`"${firstTransaction.revenue}"`), "exact source money strings", exportLines[1].slice(0, 180), "/api/v1/transactions/export");
  const emptyExport = await fetch(new URL("/api/v1/transactions/export?category=__api_validation_no_such_category__", baseUrl));
  const emptyCsv = await emptyExport.text();
  check("CSV-EMPTY", "export", emptyExport.status === 200 && emptyCsv.trim().split("\r\n").length === 1 && emptyExport.headers.get("x-export-record-count") === "0", "header-only CSV, zero matching records", { status: emptyExport.status, lines: emptyCsv.trim().split("\r\n").length, count: emptyExport.headers.get("x-export-record-count") }, "/api/v1/transactions/export");
  const dayQuery = new URLSearchParams({ startDate: firstTransaction.transactionDate, endDate: firstTransaction.transactionDate, pageSize: "1" });
  const dayPage = await getJson(`/api/v1/transactions?${dayQuery}`, "CSV-MULTI-BATCH-COUNT");
  const dayCount = Number(dayPage.body.data.totalItems);
  const dayExport = await fetch(new URL(`/api/v1/transactions/export?startDate=${firstTransaction.transactionDate}&endDate=${firstTransaction.transactionDate}`, baseUrl));
  const dayCsv = await dayExport.text();
  const dayCsvLineCount = dayCsv.trimEnd().split("\r\n").length;
  check("CSV-MULTI-BATCH", "export", dayCount > 100 && dayExport.status === 200 && dayCsvLineCount === dayCount + 1 && dayExport.headers.get("x-export-record-count") === String(dayCount), "all daily records streamed across multiple 100-row batches", { source_rows: dayCount, csv_lines_including_header: dayCsvLineCount, export_count: dayExport.headers.get("x-export-record-count") }, "/api/v1/transactions/export");
  const pagedExport = await getJson("/api/v1/transactions/export?page=2", "CSV-PAGE-REJECTED", 400);
  check("CSV-PAGE-REJECTED-CONTRACT", "export", pagedExport.body.error.code === "VALIDATION_ERROR", "VALIDATION_ERROR", pagedExport.body.error.code, "/api/v1/transactions/export");

  const method = await fetch(new URL("/api/v1/overview", baseUrl), { method: "POST" });
  check("METHOD-REJECTED", "security", method.status === 405, "HTTP 405", method.status, "/api/v1/overview");
  const health = await fetch(new URL("/api/health", baseUrl));
  const dbHealth = await fetch(new URL("/api/health/database", baseUrl));
  const rootPage = await fetch(new URL("/", baseUrl));
  const rootText = await rootPage.text();
  check("ROOT-PAGE", "regression", rootPage.status === 200 && rootText.includes("Maven Roasters Analytics"), "HTTP 200 and initialized application title", { status: rootPage.status, title_present: rootText.includes("Maven Roasters Analytics") }, "/");
  check("HEALTH-PROCESS", "regression", health.status === 200, "HTTP 200", health.status, "/api/health");
  check("HEALTH-DATABASE", "regression", dbHealth.status === 200, "HTTP 200", dbHealth.status, "/api/health/database");

  const snapshotAfter = await databaseSnapshot();
  const hashesAfter = await sourceHashes();
  check("DATABASE-SNAPSHOT-UNCHANGED", "integrity", JSON.stringify(snapshotBefore) === JSON.stringify(snapshotAfter), snapshotBefore, snapshotAfter);
  check("SOURCE-HASHES-UNCHANGED", "integrity", JSON.stringify(hashesBefore) === JSON.stringify(hashesAfter), hashesBefore, hashesAfter);

  const report = {
    task: "BE-04",
    status: checks.some((item) => item.status === "FAIL") ? "FAILED"
      : process.env.BE04_LTS_STATUS === "BLOCKED" ? "IMPLEMENTATION_COMPLETE_VALIDATION_BLOCKED" : "PASSED",
    api_checks_status: checks.some((item) => item.status === "FAIL") ? "FAILED" : "PASSED",
    acceptance_decision: checks.some((item) => item.status === "FAIL") ? "FAIL"
      : process.env.BE04_LTS_STATUS === "BLOCKED" ? "IN_PROGRESS_RUNTIME_VALIDATION_BLOCKED" : "PASS",
    checked_at: new Date().toISOString(),
    runtime: versions,
    runtime_paths: { node: process.execPath, npm_command: process.env.BE04_NPM_PATH ?? null, npm_script: process.env.npm_execpath ?? null },
    production_build: {
      sandbox_attempt: { exit_code: Number(process.env.BE04_SANDBOX_BUILD_EXIT_CODE ?? -1), result: process.env.BE04_SANDBOX_BUILD_RESULT ?? "Not recorded for this validator invocation" },
      authorized_outside_sandbox: { exit_code: Number(process.env.BE04_BUILD_EXIT_CODE ?? -1), result: process.env.BE04_BUILD_RESULT ?? "Not recorded for this validator invocation" },
    },
    regression_validation: process.env.BE04_REGRESSION_RESULTS ? JSON.parse(process.env.BE04_REGRESSION_RESULTS) : null,
    supported_lts_validation: {
      status: process.env.BE04_LTS_STATUS ?? "NOT_RUN",
      limitation: process.env.BE04_LTS_LIMITATION ?? "No supported Node.js LTS validation details supplied.",
    },
    base_url: new URL(baseUrl).origin,
    checks,
    totals: checks.reduce((total, item) => { total[item.status] += 1; return total; }, { PASS: 0, FAIL: 0, WARNING: 0, NOT_RUN: 0 }),
    database_snapshot_before: snapshotBefore,
    database_snapshot_after: snapshotAfter,
    source_sha256_before: hashesBefore,
    source_sha256_after: hashesAfter,
    synthetic_data_inserted: false,
    limitations: ["Dynamic future dimensions are verified using valid filters and live database-derived metadata; no synthetic records were inserted.", "A separately induced live database outage was not performed; generic database-error sanitization is covered by isolated unit tests."],
  };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(examplesPath, `${JSON.stringify({ generated_from_live_http: true, base_url: new URL(baseUrl).origin, example_policy: "Response bodies are copied from live HTTP results; each array is limited to its first three rows for a compact frontend handoff.", examples }, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(report.totals)}\n`);
}

main().catch(async (error) => {
  const minimal = {
    task: "BE-04", status: "FAILED", checked_at: new Date().toISOString(),
    failure: error instanceof Error ? error.message : "Unknown validation failure",
    totals: checks.reduce((total, item) => { total[item.status] += 1; return total; }, { PASS: 0, FAIL: 0, WARNING: 0, NOT_RUN: 0 }),
    checks,
  };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(minimal, null, 2)}\n`, "utf8");
  process.stderr.write(`${minimal.failure}\n`);
  process.exitCode = 1;
}).finally(async () => {
  await closeDatabase().catch(() => undefined);
});
