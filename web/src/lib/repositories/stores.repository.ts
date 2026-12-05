import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, TimeSeriesPoint } from "@/types/analytics";
import { transactionWhere } from "@/lib/repositories/sql";

export async function getStoreRevenueTrend(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }): Promise<Array<TimeSeriesPoint & { storeId: string; storeLocation: string }>> {
  const where = transactionWhere(sql, { ...filters, ...range });
  const rows = await sql<Array<{ store_id: string; store_location: string; period_start: string; period_label: string; revenue: string; transactions: string; quantity: string }>>`
    WITH calendar AS (
      SELECT generate_series(date_trunc('month', ${range.startDate}::date), date_trunc('month', ${range.endDate}::date), interval '1 month')::date AS period_start
    ), stores AS (
      SELECT DISTINCT v.store_id, v.store_location FROM analytics.v_transactions_enriched v
      ${transactionWhere(sql, filters, { omit: "startDate" })}
    ), monthly AS (
      SELECT v.store_id, v.store_location, date_trunc('month', v.transaction_date)::date AS period_start,
             SUM(v.revenue)::text AS revenue, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.store_id, v.store_location, date_trunc('month', v.transaction_date)::date
    )
    SELECT s.store_id::text AS store_id, s.store_location, c.period_start::text AS period_start,
           to_char(c.period_start, 'YYYY-MM') AS period_label, COALESCE(m.revenue, '0.00') AS revenue,
           COALESCE(m.transactions, '0') AS transactions, COALESCE(m.quantity, '0') AS quantity
    FROM stores s CROSS JOIN calendar c LEFT JOIN monthly m ON m.store_id=s.store_id AND m.period_start=c.period_start
    ORDER BY s.store_id, c.period_start
  `;
  return rows.map((row) => ({
    storeId: row.store_id, storeLocation: row.store_location, periodStart: row.period_start,
    periodLabel: row.period_label, revenue: row.revenue, transactions: row.transactions, quantity: row.quantity,
  }));
}

export async function getStoreCategoryPerformance(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ store_id: string; store_location: string; product_category: string; revenue: string; transactions: string; quantity: string }>>`
    SELECT v.store_id::text AS store_id, v.store_location, v.product_category,
           SUM(v.revenue)::text AS revenue, COUNT(DISTINCT v.transaction_id)::text AS transactions,
           SUM(v.transaction_qty)::text AS quantity
    FROM analytics.v_transactions_enriched v ${where}
    GROUP BY v.store_id, v.store_location, v.product_category
    ORDER BY v.store_id, SUM(v.revenue) DESC, v.product_category
  `;
}

export async function getStorePeakHours(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ store_id: string; store_location: string; hour: number; transactions: string; revenue: string; rank: number }>>`
    WITH hourly AS (
      SELECT v.store_id, v.store_location, v.hour,
             COUNT(DISTINCT v.transaction_id)::text AS transactions, SUM(v.revenue)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.store_id, v.store_location, v.hour
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY transactions::bigint DESC, hour ASC)::integer AS rank
      FROM hourly
    )
    SELECT store_id::text, store_location, hour::integer, transactions, revenue, rank
    FROM ranked ORDER BY store_id, rank
  `;
}
