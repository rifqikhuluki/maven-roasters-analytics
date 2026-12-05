import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, DatasetMetadata, FilterOption } from "@/types/analytics";
import { transactionWhere } from "@/lib/repositories/sql";

type CoverageRow = { start_date: string | null; end_date: string | null; transaction_count: string };

async function readCoverage(sql: Sql, filters?: AnalyticsFilters): Promise<CoverageRow> {
  const where = filters ? transactionWhere(sql, filters) : sql``;
  const [row] = await sql<CoverageRow[]>`
    SELECT MIN(v.transaction_date)::text AS start_date,
           MAX(v.transaction_date)::text AS end_date,
           COUNT(*)::text AS transaction_count
    FROM analytics.v_transactions_enriched AS v
    ${where}
  `;
  return row ?? { start_date: null, end_date: null, transaction_count: "0" };
}

export async function getDatasetMetadata(
  sql: Sql,
  filters: AnalyticsFilters,
): Promise<DatasetMetadata> {
  const [globalCoverage, filteredCoverage, stores, categories, productTypes, products, years, yearMonths, weekdays, hours, periods] = await Promise.all([
    readCoverage(sql),
    readCoverage(sql, filters),
    sql`SELECT DISTINCT v.store_id::text AS value, v.store_location AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "storeIds" })} ORDER BY label, value`,
    sql`SELECT DISTINCT v.product_category AS value, v.product_category AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "productCategories" })} ORDER BY label`,
    sql`SELECT DISTINCT v.product_type AS value, v.product_type AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "productTypes" })} ORDER BY label`,
    sql`SELECT DISTINCT v.product_id::text AS value, v.product_detail AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "productIds" })} ORDER BY label, value`,
    sql`SELECT DISTINCT v.year::integer AS value, v.year::text AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "startDate" })} ORDER BY value`,
    sql`SELECT DISTINCT v.year_month AS value, v.year_month AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "startDate" })} ORDER BY value`,
    sql`SELECT DISTINCT v.day_of_week::integer AS value, v.day_name AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "dayOfWeeks" })} ORDER BY value`,
    sql`SELECT DISTINCT v.hour::integer AS value, lpad(v.hour::text, 2, '0') || ':00' AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "hours" })} ORDER BY value`,
    sql`SELECT DISTINCT v.time_period AS value, v.time_period AS label FROM analytics.v_transactions_enriched v ${transactionWhere(sql, filters, { omit: "timePeriods" })} ORDER BY label`,
  ]);

  return {
    globalCoverage: { startDate: globalCoverage.start_date, endDate: globalCoverage.end_date, transactionCount: globalCoverage.transaction_count },
    filteredCoverage: { startDate: filteredCoverage.start_date, endDate: filteredCoverage.end_date, transactionCount: filteredCoverage.transaction_count },
    filters: {
      stores: stores as unknown as FilterOption[],
      categories: categories as unknown as FilterOption[],
      productTypes: productTypes as unknown as FilterOption[],
      products: products as unknown as FilterOption[],
      years: years as unknown as FilterOption<number>[],
      yearMonths: yearMonths as unknown as FilterOption[],
      weekdays: weekdays as unknown as FilterOption<number>[],
      hours: hours as unknown as FilterOption<number>[],
      timePeriods: periods as unknown as DatasetMetadata["filters"]["timePeriods"],
    },
  };
}

export async function getGlobalCoverage(sql: Sql): Promise<{ startDate: string | null; endDate: string | null; transactionCount: string }> {
  const coverage = await readCoverage(sql);
  return { startDate: coverage.start_date, endDate: coverage.end_date, transactionCount: coverage.transaction_count };
}
