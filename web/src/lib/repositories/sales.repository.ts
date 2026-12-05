import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, Granularity, TimeSeriesPoint } from "@/types/analytics";
import { transactionWhere } from "@/lib/repositories/sql";

const steps: Record<Granularity, string> = { day: "1 day", week: "1 week", month: "1 month", quarter: "3 months" };
const dateTrunc: Record<Granularity, string> = { day: "day", week: "week", month: "month", quarter: "quarter" };

export async function getSalesTimeSeries(
  sql: Sql,
  filters: AnalyticsFilters,
  range: { startDate: string; endDate: string },
  granularity: Granularity,
): Promise<TimeSeriesPoint[]> {
  const where = transactionWhere(sql, { ...filters, ...range });
  const step = steps[granularity];
  const trunc = dateTrunc[granularity];
  const rows = await sql<Array<{ period_start: string; period_label: string; revenue: string; transactions: string; quantity: string; revenue_growth_percent: string | null }>>`
    WITH calendar AS (
      SELECT generate_series(
        date_trunc(${trunc}, ${range.startDate}::date),
        date_trunc(${trunc}, ${range.endDate}::date),
        ${step}::interval
      )::date AS period_start
    ), aggregated AS (
      SELECT date_trunc(${trunc}, v.transaction_date)::date AS period_start,
             SUM(v.revenue)::text AS revenue,
             COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY 1
    ), merged AS (
      SELECT c.period_start,
             CASE ${granularity}
               WHEN 'day' THEN to_char(c.period_start, 'YYYY-MM-DD')
               WHEN 'week' THEN to_char(c.period_start, 'IYYY-"W"IW')
               WHEN 'month' THEN to_char(c.period_start, 'YYYY-MM')
               ELSE to_char(c.period_start, 'YYYY-"Q"Q')
             END AS period_label,
             COALESCE(a.revenue, '0.00') AS revenue,
             COALESCE(a.transactions, '0') AS transactions,
             COALESCE(a.quantity, '0') AS quantity
      FROM calendar c LEFT JOIN aggregated a USING (period_start)
    ), compared AS (
      SELECT *, LAG(revenue::numeric) OVER (ORDER BY period_start) AS previous_revenue
      FROM merged
    )
    SELECT period_start::text, period_label, revenue, transactions, quantity,
           CASE WHEN previous_revenue > 0
                THEN ROUND((revenue::numeric - previous_revenue) / previous_revenue * 100, 6)::text
                ELSE NULL END AS revenue_growth_percent
    FROM compared ORDER BY period_start
  `;
  return rows.map((row) => ({
    periodStart: row.period_start,
    periodLabel: row.period_label,
    revenue: row.revenue,
    transactions: row.transactions,
    quantity: row.quantity,
    revenueGrowthPercent: row.revenue_growth_percent,
  }));
}

export async function getMonthlyGrowthSeries(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }) {
  return getSalesTimeSeries(sql, filters, range, "month");
}
