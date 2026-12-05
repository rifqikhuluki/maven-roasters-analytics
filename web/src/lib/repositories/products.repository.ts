import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, RankedProduct, TimeSeriesPoint } from "@/types/analytics";
import { revenueContributionPercent } from "@/lib/analytics/metrics";
import { compareDecimalStrings } from "@/lib/analytics/metrics";
import { transactionWhere } from "@/lib/repositories/sql";

type ProductRow = {
  product_id: string;
  product_detail: string;
  product_category: string;
  product_type: string;
  transactions: string;
  quantity: string;
  revenue: string;
  total_revenue: string;
  revenue_rank: number;
  quantity_rank: number;
};

function mapProduct(row: ProductRow): RankedProduct {
  return {
    productId: row.product_id,
    productDetail: row.product_detail,
    productCategory: row.product_category,
    productType: row.product_type,
    transactions: row.transactions,
    quantity: row.quantity,
    revenue: row.revenue,
    revenueContributionPercent: revenueContributionPercent(row.revenue, row.total_revenue) ?? "0.000000",
    revenueRank: row.revenue_rank,
    quantityRank: row.quantity_rank,
  };
}

async function productRankedRows(sql: Sql, filters: AnalyticsFilters, limit: number | null, order: "revenue" | "quantity", direction: "asc" | "desc") {
  const where = transactionWhere(sql, filters);
  const orderBy = order === "revenue"
    ? direction === "asc" ? sql`revenue::numeric ASC, product_id ASC` : sql`revenue::numeric DESC, product_id ASC`
    : direction === "asc" ? sql`quantity::bigint ASC, product_id ASC` : sql`quantity::bigint DESC, product_id ASC`;
  const limitFragment = limit === null ? sql`` : sql`LIMIT ${limit}`;
  return await sql<ProductRow[]>`
    WITH product_sales AS (
      SELECT v.product_id, v.product_detail, v.product_category, v.product_type,
             COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity,
             SUM(v.revenue)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.product_id, v.product_detail, v.product_category, v.product_type
    ), ranked AS (
      SELECT *, COALESCE(SUM(revenue::numeric) OVER (), 0.00::numeric)::text AS total_revenue,
             ROW_NUMBER() OVER (ORDER BY revenue::numeric DESC, product_id ASC)::integer AS revenue_rank,
             ROW_NUMBER() OVER (ORDER BY quantity::bigint DESC, product_id ASC)::integer AS quantity_rank
      FROM product_sales
    )
    SELECT * FROM ranked ORDER BY ${orderBy} ${limitFragment}
  `;
}

export async function getProductRankings(sql: Sql, filters: AnalyticsFilters, limit = 10): Promise<RankedProduct[]> {
  const rows = await productRankedRows(sql, filters, limit, "revenue", "desc");
  return rows.map(mapProduct);
}

export async function getProductQuantityRankings(sql: Sql, filters: AnalyticsFilters, limit = 10): Promise<RankedProduct[]> {
  const rows = await productRankedRows(sql, filters, limit, "quantity", "desc");
  return rows.map(mapProduct);
}

export async function getBottomProducts(sql: Sql, filters: AnalyticsFilters, limit = 10): Promise<RankedProduct[]> {
  const rows = await productRankedRows(sql, filters, limit, "revenue", "asc");
  return rows.map(mapProduct);
}

export async function getProductPerformance(sql: Sql, filters: AnalyticsFilters): Promise<RankedProduct[]> {
  const rows = await productRankedRows(sql, filters, null, "revenue", "desc");
  return rows.map(mapProduct);
}

export async function getProductPareto(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  const rows = await sql<Array<{ product_id: string; product_detail: string; revenue: string; contribution_percent: string; cumulative_revenue: string; cumulative_percent: string; revenue_before: string; abc_class: "A" | "B" | "C"; product_rank: number }>>`
    WITH product_sales AS (
      SELECT v.product_id, v.product_detail, SUM(v.revenue) AS revenue
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY v.product_id, v.product_detail
    ), ranked AS (
      SELECT *, SUM(revenue) OVER () AS total_revenue,
             SUM(revenue) OVER (ORDER BY revenue DESC, product_id ASC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cumulative_revenue,
             COALESCE(SUM(revenue) OVER (ORDER BY revenue DESC, product_id ASC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0::numeric) AS revenue_before,
             ROW_NUMBER() OVER (ORDER BY revenue DESC, product_id ASC)::integer AS product_rank
      FROM product_sales
    )
    SELECT product_id::text, product_detail, revenue::text,
           CASE WHEN total_revenue > 0 THEN ROUND(revenue / total_revenue * 100, 6)::text ELSE NULL END AS contribution_percent,
           cumulative_revenue::text,
           CASE WHEN total_revenue > 0 THEN ROUND(cumulative_revenue / total_revenue * 100, 6)::text ELSE NULL END AS cumulative_percent,
           revenue_before::text,
           CASE WHEN total_revenue <= 0 THEN 'C'
                WHEN revenue_before / total_revenue < 0.80 THEN 'A'
                WHEN revenue_before / total_revenue < 0.95 THEN 'B'
                ELSE 'C' END AS abc_class,
           product_rank
    FROM ranked ORDER BY product_rank
  `;
  const products = rows.map((row) => ({
    productId: row.product_id,
    productDetail: row.product_detail,
    revenue: row.revenue,
    contributionPercent: row.contribution_percent,
    cumulativeRevenue: row.cumulative_revenue,
    cumulativeContributionPercent: row.cumulative_percent,
    revenueBefore: row.revenue_before,
    abcClass: row.abc_class,
    rank: row.product_rank,
  }));
  const classCounts = products.reduce((counts, row) => ({ ...counts, [row.abcClass]: counts[row.abcClass] + 1 }), { A: 0, B: 0, C: 0 });
  const thresholdProduct = products.find((row) => row.cumulativeContributionPercent !== null && compareDecimalStrings(row.cumulativeContributionPercent, "80") >= 0);
  return { products, classCounts, productCountTo80Percent: thresholdProduct?.rank ?? null };
}

export async function getProductTypePerformance(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  const rows = await sql<Array<{ product_type: string; transactions: string; quantity: string; revenue: string; total_revenue: string }>>`
    WITH type_sales AS (
      SELECT v.product_type, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity, SUM(v.revenue)::text AS revenue
      FROM analytics.v_transactions_enriched v ${where} GROUP BY v.product_type
    )
    SELECT *, SUM(revenue::numeric) OVER ()::text AS total_revenue
    FROM type_sales ORDER BY revenue::numeric DESC, product_type ASC
  `;
  return rows.map((row) => ({
    productType: row.product_type, transactions: row.transactions, quantity: row.quantity,
    revenue: row.revenue, contributionPercent: revenueContributionPercent(row.revenue, row.total_revenue) ?? "0.000000",
  }));
}

export async function getProductTrend(sql: Sql, filters: AnalyticsFilters, range: { startDate: string; endDate: string }) : Promise<TimeSeriesPoint[]> {
  const where = transactionWhere(sql, { ...filters, ...range });
  const rows = await sql<Array<{ period_start: string; period_label: string; revenue: string; transactions: string; quantity: string }>>`
    WITH calendar AS (
      SELECT generate_series(date_trunc('month', ${range.startDate}::date), date_trunc('month', ${range.endDate}::date), interval '1 month')::date AS period_start
    ), monthly AS (
      SELECT date_trunc('month', v.transaction_date)::date AS period_start,
             SUM(v.revenue)::text AS revenue, COUNT(DISTINCT v.transaction_id)::text AS transactions,
             SUM(v.transaction_qty)::text AS quantity
      FROM analytics.v_transactions_enriched v ${where}
      GROUP BY date_trunc('month', v.transaction_date)::date
    )
    SELECT c.period_start::text, to_char(c.period_start, 'YYYY-MM') AS period_label,
           COALESCE(m.revenue, '0.00') AS revenue, COALESCE(m.transactions, '0') AS transactions,
           COALESCE(m.quantity, '0') AS quantity
    FROM calendar c LEFT JOIN monthly m USING(period_start) ORDER BY c.period_start
  `;
  return rows.map((row) => ({ periodStart: row.period_start, periodLabel: row.period_label, revenue: row.revenue, transactions: row.transactions, quantity: row.quantity }));
}

export async function getProductMixByStore(sql: Sql, filters: AnalyticsFilters) {
  const where = transactionWhere(sql, filters);
  return await sql<Array<{ store_id: string; store_location: string; product_category: string; revenue: string; quantity: string }>>`
    SELECT v.store_id::text AS store_id, v.store_location, v.product_category,
           SUM(v.revenue)::text AS revenue, SUM(v.transaction_qty)::text AS quantity
    FROM analytics.v_transactions_enriched v ${where}
    GROUP BY v.store_id, v.store_location, v.product_category
    ORDER BY v.store_id, v.product_category
  `;
}
