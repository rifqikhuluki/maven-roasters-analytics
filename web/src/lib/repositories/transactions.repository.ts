import "server-only";

import type { Sql } from "postgres";
import type { AnalyticsFilters, Page, TransactionQuery, TransactionRow } from "@/types/analytics";
import { escapeLikeLiteral } from "@/lib/analytics/filters";
import { transactionWhere } from "@/lib/repositories/sql";

const sortableColumns: Record<TransactionQuery["sortBy"], string> = {
  transaction_id: "transaction_id",
  transaction_date: "transaction_date",
  transaction_time: "transaction_time",
  transaction_qty: "transaction_qty",
  unit_price: "unit_price",
  revenue: "revenue",
  store_location: "store_location",
  product_category: "product_category",
  product_type: "product_type",
  product_detail: "product_detail",
};

type TransactionDbRow = {
  transaction_id: string | null;
  transaction_date: string | null;
  transaction_time: string | null;
  transaction_qty: number | null;
  store_id: string | null;
  store_location: string | null;
  product_id: string | null;
  unit_price: string | null;
  product_category: string | null;
  product_type: string | null;
  product_detail: string | null;
  revenue: string | null;
  year: number | null;
  month: number | null;
  year_month: string | null;
  quarter: number | null;
  week: string | null;
  day_name: string | null;
  day_of_week: number | null;
  is_weekend: boolean | null;
  hour: number | null;
  time_period: "Morning" | "Afternoon" | "Evening" | "Other" | null;
};

function mapRow(row: TransactionDbRow): TransactionRow | null {
  if (row.transaction_id === null) return null;
  return {
    transactionId: row.transaction_id,
    transactionDate: row.transaction_date!,
    transactionTime: row.transaction_time!,
    transactionQty: row.transaction_qty!,
    storeId: row.store_id!,
    storeLocation: row.store_location!,
    productId: row.product_id!,
    unitPrice: row.unit_price!,
    productCategory: row.product_category!,
    productType: row.product_type!,
    productDetail: row.product_detail!,
    revenue: row.revenue!,
    year: row.year!,
    month: row.month!,
    yearMonth: row.year_month!,
    quarter: row.quarter!,
    week: row.week!,
    dayName: row.day_name!,
    dayOfWeek: row.day_of_week!,
    isWeekend: row.is_weekend!,
    hour: row.hour!,
    timePeriod: row.time_period!,
  };
}

export async function getTransactions(sql: Sql, filters: AnalyticsFilters, query: Omit<TransactionQuery, "filters">): Promise<Page<TransactionRow>> {
  const escapedSearch = query.search ? `%${escapeLikeLiteral(query.search)}%` : null;
  const searchCondition = escapedSearch
    ? sql`(v.transaction_id::text ILIKE ${escapedSearch} ESCAPE E'\\\\' OR v.product_detail ILIKE ${escapedSearch} ESCAPE E'\\\\')`
    : sql``;
  const where = transactionWhere(sql, filters, { extra: escapedSearch ? [searchCondition] : [] });
  const column = sortableColumns[query.sortBy];
  const direction = query.sortDirection === "asc" ? sql`ASC` : sql`DESC`;
  const pageOrderBy = query.sortBy === "transaction_id"
    ? sql`v.${sql(column)} ${direction}`
    : sql`v.${sql(column)} ${direction}, v.transaction_id ASC`;
  const finalOrderBy = query.sortBy === "transaction_id"
    ? sql`page_rows.${sql(column)} ${direction}`
    : sql`page_rows.${sql(column)} ${direction}, page_rows.transaction_id ASC`;
  const offset = (query.page - 1) * query.pageSize;
  const rows = await sql<Array<TransactionDbRow & { total_count: string }>>`
    WITH filtered AS MATERIALIZED (
      SELECT v.transaction_id::text AS transaction_id, v.transaction_date::text AS transaction_date,
             v.transaction_time::text AS transaction_time, v.transaction_qty,
             v.store_id::text AS store_id, v.store_location, v.product_id::text AS product_id,
             v.unit_price::text AS unit_price, v.product_category,
             v.product_type, v.product_detail, v.revenue::text AS revenue, v.year, v.month, v.year_month,
             v.quarter, v.week, v.day_name, v.day_of_week, v.is_weekend, v.hour, v.time_period
      FROM analytics.v_transactions_enriched v ${where}
    ), total AS (SELECT COUNT(*)::text AS total_count FROM filtered),
    page_rows AS (
      SELECT v.* FROM filtered v ORDER BY ${pageOrderBy} LIMIT ${query.pageSize} OFFSET ${offset}
    )
    SELECT total.total_count, page_rows.*
    FROM total LEFT JOIN page_rows ON TRUE
    ORDER BY ${finalOrderBy}
  `;
  const totalItems = rows[0]?.total_count ?? "0";
  const items = rows.map(mapRow).filter((row): row is TransactionRow => row !== null);
  const total = BigInt(totalItems);
  const totalPages = Number((total + BigInt(query.pageSize) - BigInt(1)) / BigInt(query.pageSize));
  return {
    items,
    page: query.page,
    pageSize: query.pageSize,
    totalItems,
    totalPages,
    hasNextPage: query.page < totalPages,
    hasPreviousPage: query.page > 1 && totalPages > 0,
  };
}

export async function getTransactionDetail(sql: Sql, transactionId: string): Promise<TransactionRow | null> {
  const [row] = await sql<TransactionDbRow[]>`
    SELECT v.transaction_id::text AS transaction_id, v.transaction_date::text AS transaction_date,
           v.transaction_time::text AS transaction_time, v.transaction_qty, v.store_id::text AS store_id,
           v.store_location, v.product_id::text AS product_id, v.unit_price::text AS unit_price,
           v.product_category, v.product_type, v.product_detail, v.revenue::text AS revenue,
           v.year, v.month, v.year_month, v.quarter, v.week, v.day_name, v.day_of_week,
           v.is_weekend, v.hour, v.time_period
    FROM analytics.v_transactions_enriched v WHERE v.transaction_id = ${transactionId}::bigint
    LIMIT 1
  `;
  return row ? mapRow(row) : null;
}
