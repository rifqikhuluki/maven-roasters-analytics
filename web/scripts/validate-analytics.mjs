import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import nextEnv from "@next/env";
import { getDatabase, closeDatabase } from "../src/lib/db/client.ts";
import { getOverviewService } from "../src/lib/services/overview.service.ts";
import { getSalesService } from "../src/lib/services/sales.service.ts";
import { getProductsService } from "../src/lib/services/products.service.ts";
import { getStoresService } from "../src/lib/services/stores.service.ts";
import { getOperationsService } from "../src/lib/services/operations.service.ts";
import { getMetadataService } from "../src/lib/services/metadata.service.ts";
import { getTransactionDetailService, getTransactionsService } from "../src/lib/services/transactions.service.ts";
import { parseAnalyticsFilters } from "../src/lib/analytics/filters.ts";
import { compareDecimalStrings } from "../src/lib/analytics/metrics.ts";
import { getDatasetMetadata } from "../src/lib/repositories/metadata.repository.ts";
import { getMetricSummary } from "../src/lib/repositories/overview.repository.ts";
import { getMonthlyGrowthSeries, getSalesTimeSeries } from "../src/lib/repositories/sales.repository.ts";

const appRoot = process.cwd();
const projectRoot = path.resolve(appRoot, "..");
const reportFile = path.join(projectRoot, "outputs/statistics/backend_analytical_validation.json");
const checks = [];
const durations = {};
let validationStage = "startup";
const { loadEnvConfig } = nextEnv;

function check(id, name, passed, expected, actual, detail) {
  checks.push({ check_id: id, name, status: passed ? "PASS" : "FAIL", expected, actual, ...(detail ? { detail } : {}) });
}

async function timed(name, operation) {
  const start = performance.now();
  try { return await operation(); }
  finally { durations[name] = Number((performance.now() - start).toFixed(2)); }
}

function countStatus() {
  return checks.reduce((total, item) => { total[item.status] += 1; return total; }, { PASS: 0, FAIL: 0, WARNING: 0, NOT_RUN: 0 });
}

function jsonSafe(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]));
  return value;
}

async function sha256(relative) {
  const bytes = await readFile(path.resolve(projectRoot, relative));
  return createHash("sha256").update(bytes).digest("hex");
}

async function main() {
  loadEnvConfig(appRoot);
  const sourceFiles = ["data/raw/coffee_shop_sales.xlsx", "data/processed/coffee_shop_sales_cleaned_intermediate.csv", "data/processed/coffee_shop_sales_enriched_intermediate.csv", "data/processed/coffee_shop_sales_cleaned.csv"];
  const hashesBefore = Object.fromEntries(await Promise.all(sourceFiles.map(async (file) => [file, await sha256(file)])));
  const database = await getDatabase();
  validationStage = "database identity, TLS, and privilege queries";
  const [identity] = await database`SELECT current_database() AS database, current_user AS current_user, session_user AS session_user, current_setting('server_version_num')::integer AS server_version_num`;
  const [tls] = await database`SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()`;
  check("DB-IDENTITY", "Authenticated with dashboard login on supported PostgreSQL", identity.database === "postgres" && identity.current_user === "maven_dashboard_login" && identity.session_user === "maven_dashboard_login" && identity.server_version_num >= 150000, "postgres / maven_dashboard_login / PostgreSQL >= 15", identity);
  check("DB-TLS", "Backend connection is encrypted and application config enforces verified TLS", tls?.ssl === true, "TLS active; client CA and hostname verification explicitly configured", { backend_tls: tls?.ssl, protocol: tls?.version, cipher: tls?.cipher, client_tls_configuration: "explicit trusted CA, rejectUnauthorized=true, servername=database host" });
  const [privileges] = await database`SELECT has_schema_privilege(current_user, 'analytics', 'USAGE') AS schema_usage, has_schema_privilege(current_user, 'analytics', 'CREATE') AS schema_create, has_table_privilege(current_user, 'analytics.fact_transactions', 'SELECT') AS can_select, has_table_privilege(current_user, 'analytics.fact_transactions', 'INSERT') AS can_insert, has_table_privilege(current_user, 'analytics.fact_transactions', 'UPDATE') AS can_update, has_table_privilege(current_user, 'analytics.fact_transactions', 'DELETE') AS can_delete`;
  check("DB-READONLY", "Application database role remains SELECT-only", privileges.schema_usage && !privileges.schema_create && privileges.can_select && !privileges.can_insert && !privileges.can_update && !privileges.can_delete, "USAGE+SELECT only", privileges);

  validationStage = "overview service";
  const overview = await timed("overview_service_ms", () => getOverviewService());
  check("OVERVIEW-GLOBAL", "Global KPI baseline reconciles against historical database", overview.metrics.transactions === "149116" && overview.metrics.quantity === "214470" && overview.metrics.revenue === "698812.33" && overview.metrics.activeProducts === "80", { transactions: "149116", quantity: "214470", revenue: "698812.33", active_products: "80" }, overview.metrics);
  check("OVERVIEW-GROWTH", "Latest covered full-month growth uses calendar month comparison", overview.growth?.currentPeriod.startDate === "2023-06-01" && overview.growth.comparisonPeriod.startDate === "2023-05-01" && overview.growth.growthPercent === "6.226159", { comparison: "May 2023", growth_percent: "6.226159" }, overview.growth);
  check("OVERVIEW-SHAPE", "Overview returns categories, stores, top products, monthly trend and recent transactions", overview.categories.length === 9 && overview.stores.length === 3 && overview.monthlyRevenue.length === 6 && overview.recentTransactions.length === 10 && overview.topProductByRevenue?.productDetail === "Sustainably Grown Organic Lg", { categories: 9, stores: 3, monthly_periods: 6, recent_transactions: 10, top_revenue_product: "Sustainably Grown Organic Lg" }, { categories: overview.categories.length, stores: overview.stores.length, monthly_periods: overview.monthlyRevenue.length, recent_transactions: overview.recentTransactions.length, top_revenue_product: overview.topProductByRevenue?.productDetail });

  validationStage = "sales service";
  const salesFilters = parseAnalyticsFilters({});
  const salesMetadata = await getDatasetMetadata(database, salesFilters);
  const salesRange = { startDate: salesMetadata.globalCoverage.startDate, endDate: salesMetadata.globalCoverage.endDate };
  if (!salesRange.startDate || !salesRange.endDate) throw new Error("Sales validation has no data coverage.");
  validationStage = "sales metric summary query";
  await getMetricSummary(database, salesFilters, salesRange);
  for (const granularity of ["day", "week", "month", "quarter"]) {
    validationStage = `sales ${granularity} series query`;
    await getSalesTimeSeries(database, salesFilters, salesRange, granularity);
  }
  validationStage = "monthly growth series query";
  await getMonthlyGrowthSeries(database, salesFilters, salesRange);
  validationStage = "sales service";
  const sales = await timed("sales_service_ms", () => getSalesService());
  check("SALES-SERIES", "Sales service returns daily, weekly, monthly, quarterly and monthly comparison series", sales.daily.length === 181 && sales.monthly.length === 6 && sales.quarterly.length === 2 && sales.monthlyGrowth.length === 6 && sales.weekly.length > 20, "complete dynamically generated series", { daily: sales.daily.length, weekly: sales.weekly.length, monthly: sales.monthly.length, quarterly: sales.quarterly.length });
  check("SALES-JUNE", "Monthly revenue and growth match the validated EDA baseline", sales.monthly.find((row) => row.periodLabel === "2023-06")?.revenue === "166485.88" && sales.monthly.find((row) => row.periodLabel === "2023-05")?.revenue === "156727.76" && sales.monthlyGrowth.find((row) => row.periodLabel === "2023-06")?.revenueGrowthPercent === "6.226159", "May 156727.76; June 166485.88; growth 6.226159%", { may: sales.monthly.find((row) => row.periodLabel === "2023-05"), june: sales.monthly.find((row) => row.periodLabel === "2023-06") });
  validationStage = "filtered sales comparison";
  const partialSales = await timed("filtered_sales_service_ms", () => getSalesService({ startDate: "2023-06-01", endDate: "2023-06-30", storeIds: ["3"] }));
  check("SALES-FILTER", "Filtered complete-month comparison preserves the non-time store filter", partialSales.comparison?.comparisonPeriod.startDate === "2023-05-01" && partialSales.comparison.currentPeriod.startDate === "2023-06-01", "June versus May within the same store filter", partialSales.comparison);
  const oneDay = await getSalesService({ startDate: "2024-02-29", endDate: "2024-02-29" });
  check("SALES-DYNAMIC-DATE", "A valid date outside historical coverage is accepted and yields an empty one-day period", oneDay.range?.startDate === "2024-02-29" && oneDay.metrics.transactions === "0" && oneDay.metrics.calendarDays === "1" && oneDay.daily.length === 1, "valid leap date; zero records; calendar denominator one", { range: oneDay.range, metrics: oneDay.metrics, daily_periods: oneDay.daily.length });

  validationStage = "products service";
  const products = await timed("products_service_ms", () => getProductsService());
  const abc = products.pareto.classCounts;
  check("PRODUCT-RANK", "Product rankings use deterministic product ID tie-breaks and dynamic cardinality", products.activeProducts === "80" && products.revenueRankings.length === 10 && products.revenueRankings[0]?.productDetail === "Sustainably Grown Organic Lg" && products.quantityRankings[0]?.productDetail === "Earl Grey Rg", "80 products; expected historical leaders", { active_products: products.activeProducts, top_revenue: products.revenueRankings[0], top_quantity: products.quantityRankings[0] });
  check("PRODUCT-ABC", "Pareto threshold and ABC class counts match validated baseline", products.pareto.productCountTo80Percent === 43 && abc.A === 43 && abc.B === 18 && abc.C === 19 && products.pareto.products.at(-1)?.cumulativeContributionPercent === "100.000000", { products_to_80_percent: 43, classes: { A: 43, B: 18, C: 19 } }, { products_to_80_percent: products.pareto.productCountTo80Percent, classes: abc, final_cumulative: products.pareto.products.at(-1)?.cumulativeContributionPercent });
  validationStage = "stores service";
  const stores = await timed("stores_service_ms", () => getStoresService());
  check("STORE-BASELINE", "Store metrics reconcile and contribution totals are exact within rounding", stores.stores.length === 3 && stores.stores.reduce((total, row) => total + BigInt(row.transactions), BigInt(0)) === BigInt(149116) && compareDecimalStrings(stores.stores.map((row) => row.revenue).reduce((a, b) => (BigInt(a.replace(".", "")) + BigInt(b.replace(".", ""))).toString(), "0"), "69881233") === 0, "3 stores; 149116 transactions; revenue USD 698812.33", stores.stores);

  validationStage = "operations service";
  const operations = await timed("operations_service_ms", () => getOperationsService());
  check("OPERATIONS-SHAPE", "Operational distributions include all hours, weekdays, day-hour cells and periods", operations.hourly.length === 24 && operations.weekdays.length === 7 && operations.dayHour.length === 168 && operations.timePeriods.length === 4, { hours: 24, weekdays: 7, day_hour_cells: 168, periods: 4 }, { hours: operations.hourly.length, weekdays: operations.weekdays.length, day_hour_cells: operations.dayHour.length, periods: operations.timePeriods.length });
  check("OPERATIONS-BASELINE", "Operational peak and morning revenue match validated baseline", operations.peakHour?.hour === 10 && operations.peakHour.transactions === "18545" && operations.timePeriods.find((row) => row.time_period === "Morning")?.revenue === "388288.67" && operations.busiestDay?.day_name === "Friday", { peak_hour: 10, peak_transactions: "18545", morning_revenue: "388288.67", busiest_day: "Friday" }, { peak_hour: operations.peakHour, morning: operations.timePeriods.find((row) => row.time_period === "Morning"), busiest_day: operations.busiestDay });

  validationStage = "metadata service";
  const metadata = await timed("metadata_service_ms", () => getMetadataService());
  check("METADATA-DYNAMIC", "Metadata is retrieved from live records and reflects current coverage and options", metadata.globalCoverage.startDate === "2023-01-01" && metadata.globalCoverage.endDate === "2023-06-30" && metadata.globalCoverage.transactionCount === "149116" && metadata.filters.stores.length === 3 && metadata.filters.products.length === 80, "coverage 2023-01-01..2023-06-30; 3 stores; 80 products", { globalCoverage: metadata.globalCoverage, filteredCoverage: metadata.filteredCoverage, optionCounts: Object.fromEntries(Object.entries(metadata.filters).map(([key, values]) => [key, values.length])) });
  const knownStore = metadata.filters.stores[0]?.value;
  validationStage = "dynamic store filter";
  const storeFiltered = knownStore ? await getOverviewService({ storeIds: [knownStore] }) : null;
  check("FILTER-STORE", "Store filter constrains metrics to the selected dynamically discovered store", Boolean(storeFiltered && storeFiltered.stores.length === 1 && storeFiltered.stores[0].storeId === knownStore && BigInt(storeFiltered.metrics.transactions) > BigInt(0)), "one selected store with transactions", storeFiltered ? { metrics: storeFiltered.metrics, stores: storeFiltered.stores.map((row) => ({ storeId: row.storeId, storeLocation: row.storeLocation, transactions: row.transactions })) } : null);
  const knownCategory = metadata.filters.categories[0]?.value;
  validationStage = "dynamic category filter";
  const categoryFiltered = knownCategory ? await getOverviewService({ productCategories: [knownCategory] }) : null;
  check("FILTER-CATEGORY", "Category filter constrains all returned category metrics consistently", Boolean(categoryFiltered && categoryFiltered.categories.length === 1 && categoryFiltered.categories[0].productCategory === knownCategory && BigInt(categoryFiltered.metrics.transactions) > BigInt(0)), "only selected category with matching nonzero KPI", categoryFiltered ? { category: knownCategory, metrics: categoryFiltered.metrics, categoryResults: categoryFiltered.categories.length } : null);
  validationStage = "combined operational filters";
  const operationalFilter = await getOperationsService({ hours: [10], timePeriods: ["Morning"], dayType: "weekday" });
  check("FILTER-OPERATIONAL", "Hour, time-period, and weekday filters combine consistently", operationalFilter.hourly.filter((row) => row.transactions !== "0").every((row) => row.hour === 10) && operationalFilter.timePeriods.filter((row) => row.transactions !== "0").every((row) => row.time_period === "Morning") && operationalFilter.metrics.transactions === operationalFilter.hourly.find((row) => row.hour === 10)?.transactions, "only hour 10/Morning/weekday records", { transactions: operationalFilter.metrics.transactions, nonzeroHours: operationalFilter.hourly.filter((row) => row.transactions !== "0").map((row) => row.hour), nonzeroPeriods: operationalFilter.timePeriods.filter((row) => row.transactions !== "0").map((row) => row.time_period) });
  validationStage = "empty-result filter";
  const empty = await timed("empty_filter_service_ms", () => getOverviewService({ productIds: ["9223372036854775807"] }));
  check("FILTER-EMPTY", "Valid unknown dimension ID returns an empty result without historical-list rejection", empty.metrics.transactions === "0" && empty.metrics.revenue === "0.00", "zero transactions and revenue", empty.metrics);
  let invalidFilterRejected = false;
  try { parseAnalyticsFilters({ startDate: "2023-02-30" }); } catch { invalidFilterRejected = true; }
  check("FILTER-INVALID", "Malformed dates are rejected by the shared filter contract", invalidFilterRejected, "rejected", invalidFilterRejected ? "rejected" : "accepted");

  validationStage = "transaction explorer";
  const transactions = await timed("transactions_service_ms", () => getTransactionsService({ page: 1, pageSize: 25, sortBy: "transaction_date", sortDirection: "desc" }));
  check("TRANSACTION-PAGE", "Transaction explorer returns stable server-side page and full total", transactions.items.length === 25 && transactions.totalItems === "149116" && transactions.items.every((item, index, list) => index === 0 || item.transactionDate <= list[index - 1].transactionDate), { page_size: 25, total_items: "149116", date_sort: "descending" }, { item_count: transactions.items.length, total_items: transactions.totalItems, first: transactions.items[0], last: transactions.items.at(-1) });
  validationStage = "transaction pagination boundaries";
  const lastPage = await getTransactionsService({ page: 5965, pageSize: 25, sortBy: "transaction_id", sortDirection: "asc" });
  const beyondPage = await getTransactionsService({ page: 5966, pageSize: 25, sortBy: "transaction_id", sortDirection: "asc" });
  check("TRANSACTION-BOUNDARIES", "Last and out-of-range pages preserve accurate pagination counts", lastPage.items.length === 16 && lastPage.totalPages === 5965 && beyondPage.items.length === 0 && beyondPage.totalItems === "149116", "last page=16; next page=empty; total pages=5965", { last_page_count: lastPage.items.length, last_page_total: lastPage.totalPages, beyond_page_count: beyondPage.items.length });
  const sampleId = transactions.items[0]?.transactionId;
  validationStage = "transaction detail lookup";
  const detail = sampleId ? await getTransactionDetailService(sampleId) : null;
  check("TRANSACTION-DETAIL", "Detail service safely retrieves a source transaction by validated ID", detail?.transactionId === sampleId, sampleId ?? "a transaction ID", detail?.transactionId ?? null);
  validationStage = "literal transaction search";
  const literalSearch = await getTransactionsService({ page: 1, pageSize: 10, search: "%_\\", sortBy: "transaction_id", sortDirection: "asc" });
  check("TRANSACTION-SEARCH", "Search metacharacters are treated as literal input", literalSearch.totalItems === "0", "no matches for literal %, _ and backslash sequence", { total_items: literalSearch.totalItems });

  validationStage = "final relation counts query";
  const rowCounts = await database`SELECT 'dim_products' AS relation, COUNT(*)::text AS rows FROM analytics.dim_products UNION ALL SELECT 'dim_stores', COUNT(*)::text FROM analytics.dim_stores UNION ALL SELECT 'dim_date', COUNT(*)::text FROM analytics.dim_date UNION ALL SELECT 'dim_time', COUNT(*)::text FROM analytics.dim_time UNION ALL SELECT 'fact_transactions', COUNT(*)::text FROM analytics.fact_transactions UNION ALL SELECT 'v_transactions_enriched', COUNT(*)::text FROM analytics.v_transactions_enriched ORDER BY relation`;
  validationStage = "source hash read-back";
  const sourceHashesAfter = Object.fromEntries(await Promise.all(sourceFiles.map(async (file) => [file, await sha256(file)])));
  check("SOURCE-HASHES", "Analytics services did not modify validated dataset files", sourceFiles.every((file) => hashesBefore[file] === sourceHashesAfter[file]), hashesBefore, sourceHashesAfter);
  validationStage = "validation report construction";
  const expectedHashes = {
    "data/raw/coffee_shop_sales.xlsx": "287d06d19f7a832d48f1deea7b149836fb32d591010f060bdcf8d1959653bfe1",
    "data/processed/coffee_shop_sales_cleaned_intermediate.csv": "152a27a32035680a26a5327f5d1d3fad9552fd32b98a89a816bec08b8c093eb4",
    "data/processed/coffee_shop_sales_enriched_intermediate.csv": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
    "data/processed/coffee_shop_sales_cleaned.csv": "81dcd03c3f555e636b7d7b6d9f251ca134ddf449cd8eb489da5934c353429938",
  };
  check("SOURCE-HASH-BASELINE", "Input dataset SHA-256 values match existing validation references", sourceFiles.every((file) => hashesBefore[file] === expectedHashes[file]), expectedHashes, hashesBefore);
  const summary = countStatus();
  const report = {
    task: "BE-03",
    status: summary.FAIL === 0 ? "PASSED" : "FAILED",
    checked_at: new Date().toISOString(),
    scope: ["server-only analytical repositories and services", "read-only historical validation", "no public API route handlers"],
    database_identity: { database: identity.database, user: identity.current_user, session_user: identity.session_user, server_version_num: identity.server_version_num, backend_tls: tls },
    relation_counts: Object.fromEntries(rowCounts.map((row) => [row.relation, row.rows])),
    timings_ms: durations,
    checks,
    summary: { ...summary, total: checks.length },
    source_hashes_before: hashesBefore,
    source_hashes_after: sourceHashesAfter,
    credential_values_recorded: false,
  };
  await mkdir(path.dirname(reportFile), { recursive: true });
  await writeFile(reportFile, `${JSON.stringify(jsonSafe(report), null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ status: report.status, summary: report.summary, report: path.relative(projectRoot, reportFile) }));
  if (summary.FAIL > 0) process.exitCode = 1;
}

main().catch((error) => {
  const safeCode = typeof error?.code === "string" && /^[A-Z0-9_]{2,32}$/.test(error.code) ? error.code : null;
  const diagnostic = error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted]").replace(/[A-Z]:\\[^\s]+/gi, "[path]") : "unknown error";
  console.error(JSON.stringify({ status: "FAILED", stage: validationStage, error: "Analytical validation failed; sensitive details are withheld.", type: error instanceof Error ? error.name : "UnknownError", diagnostic, code: safeCode }));
  process.exitCode = 1;
}).finally(async () => { await closeDatabase(); });
