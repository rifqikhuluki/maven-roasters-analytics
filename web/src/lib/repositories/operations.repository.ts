import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters } from "@/types/analytics";
import { transactionWhere } from "@/lib/repositories/sql";

export async function getHourlyDistribution(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ hour: number; transactions: string; quantity: string; revenue: string }>>`
    WITH hours AS (SELECT generate_series(0, 23)::smallint AS hour), observed AS (
      SELECT v.hour, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             COALESCE(SUM(v.transaction_qty), 0)::text AS quantity,
             COALESCE(SUM(v.revenue), 0.00::numeric)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.hour
    )
    SELECT h.hour::integer, COALESCE(o.transactions, '0') AS transactions,
           COALESCE(o.quantity, '0') AS quantity, COALESCE(o.revenue, '0.00') AS revenue
    FROM hours h LEFT JOIN observed o USING(hour) ORDER BY h.hour
  `;
}

export async function getDayOfWeekDistribution(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }) {
  const where = transactionWhere(sql, { ...filters, ...range });
  return await sql<Array<{ day_of_week: number; day_name: string; transactions: string; quantity: string; revenue: string; calendar_days: string; average_daily_transactions: string; average_daily_quantity: string; average_daily_revenue: string }>>`
    WITH calendar AS (
      SELECT d::date AS calendar_date, EXTRACT(ISODOW FROM d)::smallint AS day_of_week
      FROM generate_series(${range.startDate}::date, ${range.endDate}::date, interval '1 day') d
    ), days AS (
      SELECT day_of_week, COUNT(*)::text AS calendar_days FROM calendar GROUP BY day_of_week
    ), daily AS (
      SELECT v.transaction_date, v.day_of_week, v.day_name,
             COUNT(DISTINCT v.transaction_id)::bigint AS transactions,
             SUM(v.transaction_qty)::bigint AS quantity, SUM(v.revenue) AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.transaction_date, v.day_of_week, v.day_name
    ), totals AS (
      SELECT c.day_of_week, COALESCE(SUM(d.transactions),0)::text AS transactions,
             COALESCE(SUM(d.quantity),0)::text AS quantity, COALESCE(SUM(d.revenue),0.00::numeric)::text AS revenue,
             days.calendar_days
      FROM days JOIN calendar c USING(day_of_week)
      LEFT JOIN daily d ON d.transaction_date=c.calendar_date
      GROUP BY c.day_of_week, days.calendar_days
    )
    SELECT t.day_of_week::integer,
           CASE t.day_of_week WHEN 1 THEN 'Monday' WHEN 2 THEN 'Tuesday' WHEN 3 THEN 'Wednesday'
             WHEN 4 THEN 'Thursday' WHEN 5 THEN 'Friday' WHEN 6 THEN 'Saturday' ELSE 'Sunday' END AS day_name,
           t.transactions, t.quantity, t.revenue, t.calendar_days,
           CASE WHEN t.calendar_days::integer > 0 THEN (t.transactions::numeric / t.calendar_days::integer)::text ELSE NULL END AS average_daily_transactions,
           CASE WHEN t.calendar_days::integer > 0 THEN (t.quantity::numeric / t.calendar_days::integer)::text ELSE NULL END AS average_daily_quantity,
           CASE WHEN t.calendar_days::integer > 0 THEN (t.revenue::numeric / t.calendar_days::integer)::text ELSE NULL END AS average_daily_revenue
    FROM totals t ORDER BY t.day_of_week
  `;
}

export async function getWeekdayWeekendSummary(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }) {
  const where = transactionWhere(sql, { ...filters, ...range });
  return await sql<Array<{ day_type: "Weekday" | "Weekend"; transactions: string; quantity: string; revenue: string; calendar_days: string; average_daily_transactions: string | null; average_daily_quantity: string | null; average_daily_revenue: string | null }>>`
    WITH calendar AS (
      SELECT d::date AS calendar_date, EXTRACT(ISODOW FROM d) IN (6,7) AS is_weekend
      FROM generate_series(${range.startDate}::date, ${range.endDate}::date, interval '1 day') d
    ), days AS (
      SELECT is_weekend, COUNT(*)::text AS calendar_days FROM calendar GROUP BY is_weekend
    ), daily AS (
      SELECT v.transaction_date, v.is_weekend, COUNT(DISTINCT v.transaction_id)::bigint AS transactions,
             SUM(v.transaction_qty)::bigint AS quantity, SUM(v.revenue) AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.transaction_date, v.is_weekend
    ), totals AS (
      SELECT days.is_weekend, days.calendar_days,
             COALESCE(SUM(daily.transactions),0)::text AS transactions,
             COALESCE(SUM(daily.quantity),0)::text AS quantity,
             COALESCE(SUM(daily.revenue),0.00::numeric)::text AS revenue
      FROM days JOIN calendar USING(is_weekend)
      LEFT JOIN daily ON daily.transaction_date=calendar.calendar_date
      GROUP BY days.is_weekend, days.calendar_days
    )
    SELECT CASE WHEN is_weekend THEN 'Weekend' ELSE 'Weekday' END AS day_type,
           transactions, quantity, revenue, calendar_days,
           CASE WHEN calendar_days::integer > 0 THEN (transactions::numeric / calendar_days::integer)::text ELSE NULL END AS average_daily_transactions,
           CASE WHEN calendar_days::integer > 0 THEN (quantity::numeric / calendar_days::integer)::text ELSE NULL END AS average_daily_quantity,
           CASE WHEN calendar_days::integer > 0 THEN (revenue::numeric / calendar_days::integer)::text ELSE NULL END AS average_daily_revenue
    FROM totals ORDER BY is_weekend
  `;
}

export async function getTimePeriodPerformance(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ time_period: string; transactions: string; quantity: string; revenue: string; context_revenue: string; contribution_percent: string | null }>>`
    WITH periods AS (SELECT unnest(ARRAY['Morning','Afternoon','Evening','Other']::text[]) AS time_period),
    totals AS (
      SELECT v.time_period, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             COALESCE(SUM(v.transaction_qty),0)::text AS quantity,
             COALESCE(SUM(v.revenue),0.00::numeric)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.time_period
    )
    SELECT p.time_period, COALESCE(t.transactions,'0') AS transactions,
           COALESCE(t.quantity,'0') AS quantity, COALESCE(t.revenue,'0.00') AS revenue,
           COALESCE(SUM(t.revenue::numeric) OVER (),0.00::numeric)::text AS context_revenue,
           CASE WHEN COALESCE(SUM(t.revenue::numeric) OVER (),0) > 0
             THEN (COALESCE(t.revenue,'0')::numeric / SUM(t.revenue::numeric) OVER () * 100)::text ELSE NULL END AS contribution_percent
    FROM periods p LEFT JOIN totals t USING(time_period)
    ORDER BY CASE p.time_period WHEN 'Morning' THEN 1 WHEN 'Afternoon' THEN 2 WHEN 'Evening' THEN 3 ELSE 4 END
  `;
}

export async function getDayHourHeatmap(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ day_of_week: number; day_name: string; hour: number; transactions: string; quantity: string; revenue: string }>>`
    WITH days AS (SELECT generate_series(1,7)::smallint AS day_of_week),
    hours AS (SELECT generate_series(0,23)::smallint AS hour),
    aggregates AS (
      SELECT v.day_of_week, v.day_name, v.hour, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             COALESCE(SUM(v.transaction_qty),0)::text AS quantity, COALESCE(SUM(v.revenue),0.00::numeric)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.day_of_week, v.day_name, v.hour
    )
    SELECT d.day_of_week::integer,
      CASE d.day_of_week WHEN 1 THEN 'Monday' WHEN 2 THEN 'Tuesday' WHEN 3 THEN 'Wednesday'
        WHEN 4 THEN 'Thursday' WHEN 5 THEN 'Friday' WHEN 6 THEN 'Saturday' ELSE 'Sunday' END AS day_name,
      h.hour::integer, COALESCE(a.transactions,'0') AS transactions, COALESCE(a.quantity,'0') AS quantity,
      COALESCE(a.revenue,'0.00') AS revenue
    FROM days d CROSS JOIN hours h LEFT JOIN aggregates a USING(day_of_week,hour)
    ORDER BY d.day_of_week,h.hour
  `;
}

export async function getCategoryDemandByDay(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ product_category: string; day_of_week: number; day_name: string; transactions: string; quantity: string; revenue: string }>>`
    SELECT v.product_category, v.day_of_week::integer, v.day_name,
           COUNT(DISTINCT v.transaction_id)::text AS transactions,
           SUM(v.transaction_qty)::text AS quantity, SUM(v.revenue)::text AS revenue
    FROM analytics.v_transactions_enriched v ${where}
    GROUP BY v.product_category, v.day_of_week, v.day_name
    ORDER BY v.product_category,v.day_of_week
  `;
}

export async function getProductDemandByHour(sql: Sql, filters: AnalyticsFilters, limit: number) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ product_id: string; product_detail: string; hour: number; transactions: string; quantity: string; revenue: string }>>`
    WITH selected_products AS (
      SELECT v.product_id, v.product_detail, SUM(v.revenue) AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.product_id, v.product_detail
      ORDER BY revenue DESC, v.product_id ASC LIMIT ${limit}
    )
    SELECT v.product_id::text AS product_id,v.product_detail,v.hour::integer,
           COUNT(DISTINCT v.transaction_id)::text AS transactions,SUM(v.transaction_qty)::text AS quantity,SUM(v.revenue)::text AS revenue
    FROM analytics.v_transactions_enriched v
    JOIN selected_products p USING(product_id,product_detail)
    ${where}
    GROUP BY v.product_id,v.product_detail,v.hour
    ORDER BY v.product_id,v.hour
  `;
}
