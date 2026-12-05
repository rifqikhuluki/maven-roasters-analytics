import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, CategoryMetric, MetricSummary, RankedProduct, StoreMetric, TimeSeriesPoint } from "@/types/analytics";
import { decimalRatio, revenueContributionPercent } from "@/lib/analytics/metrics";
import { calendarDayCount } from "@/lib/analytics/periods";
import { transactionWhere, rangeFilters } from "@/lib/repositories/sql";

type AggregateRow = { revenue: string; transactions: string; quantity: string; active_products: string };

export async function getMetricSummary(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string } | null): Promise<MetricSummary> {
  const scoped = range ? rangeFilters(filters, range) : filters;
  const where = transactionWhere(sql, scoped);
  const [row] = await sql<AggregateRow[]>`
    SELECT COALESCE(SUM(v.revenue), 0.00::numeric)::text AS revenue,
           COUNT(DISTINCT v.transaction_id)::text AS transactions,
           COALESCE(SUM(v.transaction_qty), 0)::text AS quantity,
           COUNT(DISTINCT v.product_id)::text AS active_products
    FROM analytics.v_transactions_enriched AS v
    ${where}
  `;
  const revenue = row?.revenue ?? "0.00";
  const transactions = row?.transactions ?? "0";
  const quantity = row?.quantity ?? "0";
  const calendarDays = range ? calendarDayCount(range) : null;
  return {
    revenue,
    transactions,
    quantity,
    averageTransactionValue: decimalRatio(revenue, transactions),
    averageUnitsPerTransaction: decimalRatio(quantity, transactions),
    averageDailyRevenue: calendarDays ? decimalRatio(revenue, String(calendarDays)) : null,
    averageDailyTransactions: calendarDays ? decimalRatio(transactions, String(calendarDays)) : null,
    activeProducts: row?.active_products ?? "0",
    calendarDays: calendarDays === null ? null : String(calendarDays),
  };
}

export async function getCategoryMetrics(sql: Sql, filters: AnalyticsFilters): Promise<CategoryMetric[]> {
  const where = transactionWhere(sql, filters);
  const rows = await sql<Array<{ category: string; transactions: string; quantity: string; revenue: string; total_revenue: string }>>`
    WITH category_sales AS (
      SELECT v.product_category AS category, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity, SUM(v.revenue)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.product_category
    )
    SELECT category, transactions, quantity, revenue,
           COALESCE(SUM(revenue::numeric) OVER (), 0.00::numeric)::text AS total_revenue
    FROM category_sales ORDER BY revenue::numeric DESC, category ASC
  `;
  return rows.map((row) => ({
    productCategory: row.category,
    transactions: row.transactions,
    quantity: row.quantity,
    revenue: row.revenue,
    contributionPercent: revenueContributionPercent(row.revenue, row.total_revenue) ?? "0.000000",
  }));
}

export async function getStoreMetrics(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string } | null): Promise<StoreMetric[]> {
  const scoped = range ? rangeFilters(filters, range) : filters;
  const where = transactionWhere(sql, scoped);
  const rows = await sql<Array<{ store_id: string; store_location: string; transactions: string; quantity: string; revenue: string; total_revenue: string }>>`
    WITH store_sales AS (
      SELECT v.store_id::text AS store_id, v.store_location, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             COALESCE(SUM(v.transaction_qty), 0)::text AS quantity,
             COALESCE(SUM(v.revenue), 0.00::numeric)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.store_id, v.store_location
    )
    SELECT *, COALESCE(SUM(revenue::numeric) OVER (), 0.00::numeric)::text AS total_revenue
    FROM store_sales ORDER BY revenue::numeric DESC, store_id::bigint ASC
  `;
  const days = range ? calendarDayCount(range) : null;
  return rows.map((row, index) => ({
    storeId: row.store_id,
    storeLocation: row.store_location,
    transactions: row.transactions,
    quantity: row.quantity,
    revenue: row.revenue,
    contributionPercent: revenueContributionPercent(row.revenue, row.total_revenue) ?? "0.000000",
    averageTransactionValue: decimalRatio(row.revenue, row.transactions),
    averageUnitsPerTransaction: decimalRatio(row.quantity, row.transactions),
    averageDailyRevenue: days ? decimalRatio(row.revenue, String(days)) : null,
    averageDailyTransactions: days ? decimalRatio(row.transactions, String(days)) : null,
    revenueRank: index + 1,
  }));
}

export async function getMonthlyRevenueTrend(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }): Promise<TimeSeriesPoint[]> {
  const where = transactionWhere(sql, rangeFilters(filters, range));
  const rows = await sql<Array<{ period_start: string; period_label: string; revenue: string; transactions: string; quantity: string; cumulative_revenue: string }>>`
    WITH calendar AS (
      SELECT generate_series(date_trunc('month', ${range.startDate}::date), date_trunc('month', ${range.endDate}::date), interval '1 month')::date AS period_start
    ), monthly AS (
      SELECT date_trunc('month', v.transaction_date)::date AS period_start,
             SUM(v.revenue)::text AS revenue, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY date_trunc('month', v.transaction_date)::date
    ), merged AS (
      SELECT c.period_start, to_char(c.period_start, 'YYYY-MM') AS period_label,
             COALESCE(m.revenue, '0.00') AS revenue,
             COALESCE(m.transactions, '0') AS transactions,
             COALESCE(m.quantity, '0') AS quantity
      FROM calendar c LEFT JOIN monthly m USING (period_start)
    )
    SELECT period_start::text, period_label, revenue, transactions, quantity,
           SUM(revenue::numeric) OVER (ORDER BY period_start ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::text AS cumulative_revenue
    FROM merged ORDER BY period_start
  `;
  return rows.map((row) => ({ ...mapTimePoint(row), cumulativeRevenue: row.cumulative_revenue }));
}

function mapTimePoint(row: { period_start: string; period_label: string; revenue: string; transactions: string; quantity: string }): TimeSeriesPoint {
  return { periodStart: row.period_start, periodLabel: row.period_label, revenue: row.revenue, transactions: row.transactions, quantity: row.quantity };
}

export async function getRecentTransactions(sql: Sql, filters: AnalyticsFilters, limit: number): Promise<Array<{ transactionId: string; date: string; time: string; productDetail: string; storeLocation: string; quantity: number; revenue: string }>> {
  const where = transactionWhere(sql, filters);
  const rows = await sql<Array<{ transaction_id: string; transaction_date: string; transaction_time: string; product_detail: string; store_location: string; transaction_qty: number; revenue: string }>>`
    SELECT v.transaction_id::text AS transaction_id, v.transaction_date::text AS transaction_date,
           v.transaction_time::text AS transaction_time, v.product_detail, v.store_location,
           v.transaction_qty, v.revenue::text AS revenue
    FROM analytics.v_transactions_enriched v ${where}
    ORDER BY v.transaction_date DESC, v.transaction_time DESC, v.transaction_id DESC
    LIMIT ${limit}
  `;
  return rows.map((row) => ({ transactionId: row.transaction_id, date: row.transaction_date, time: row.transaction_time, productDetail: row.product_detail, storeLocation: row.store_location, quantity: row.transaction_qty, revenue: row.revenue }));
}

export async function getRevenueForRange(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }): Promise<string> {
  const where = transactionWhere(sql, rangeFilters(filters, range));
  const [row] = await sql<Array<{ revenue: string }>>`
    SELECT COALESCE(SUM(v.revenue), 0.00::numeric)::text AS revenue
    FROM analytics.v_transactions_enriched v ${where}
  `;
  return row?.revenue ?? "0.00";
}

export async function getTopCategory(sql: Sql, filters: AnalyticsFilters): Promise<CategoryMetric | null> {
  const values = await getCategoryMetrics(sql, filters);
  return values[0] ?? null;
}

export async function getTopStore(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string } | null): Promise<StoreMetric | null> {
  const values = await getStoreMetrics(sql, filters, range);
  return values[0] ?? null;
}

export async function getTopProduct(sql: Sql, filters: AnalyticsFilters, by: "revenue" | "quantity"):
Promise<RankedProduct | null> {
  const where = transactionWhere(sql, filters);
  const ordering = by === "revenue" ? sql`revenue::numeric DESC, product_id ASC` : sql`quantity::bigint DESC, product_id ASC`;
  const [row] = await sql<Array<{ product_id: string; product_detail: string; product_category: string; product_type: string; transactions: string; quantity: string; revenue: string; total_revenue: string; revenue_rank: number; quantity_rank: number }>>`
    WITH product_sales AS (
      SELECT v.product_id, v.product_detail, v.product_category, v.product_type,
             COUNT(DISTINCT v.transaction_id)::text AS transactions, SUM(v.transaction_qty)::text AS quantity,
             SUM(v.revenue)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.product_id, v.product_detail, v.product_category, v.product_type
    ), ranked AS (
      SELECT *, SUM(revenue::numeric) OVER ()::text AS total_revenue,
             ROW_NUMBER() OVER (ORDER BY revenue::numeric DESC, product_id ASC)::integer AS revenue_rank,
             ROW_NUMBER() OVER (ORDER BY quantity::bigint DESC, product_id ASC)::integer AS quantity_rank
      FROM product_sales
    )
    SELECT product_id::text, product_detail, product_category, product_type, transactions, quantity, revenue,
           total_revenue, revenue_rank, quantity_rank
    FROM ranked ORDER BY ${ordering} LIMIT 1
  `;
  if (!row) return null;
  return {
    productId: row.product_id, productDetail: row.product_detail, productCategory: row.product_category,
    productType: row.product_type, transactions: row.transactions, quantity: row.quantity,
    revenue: row.revenue, revenueContributionPercent: revenueContributionPercent(row.revenue, row.total_revenue) ?? "0.000000",
    revenueRank: row.revenue_rank, quantityRank: row.quantity_rank,
  };
}
