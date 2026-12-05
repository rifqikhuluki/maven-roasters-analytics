import "server-only";

import type { Fragment, Sql } from "postgres";
import type { AnalyticsFilters } from "@/types/analytics";
import type { FilterDimension } from "@/lib/analytics/filters";

export function transactionWhere(
  sql: Sql,
  filters: AnalyticsFilters,
  options: { omit?: FilterDimension; extra?: Fragment[] } = {},
): Fragment {
  const active = options.omit ? omitDimension(filters, options.omit) : filters;
  const conditions: Array<Fragment | false> = [...(options.extra ?? [])];

  if (active.startDate) conditions.push(sql`v.transaction_date >= ${active.startDate}::date`);
  if (active.endDate) conditions.push(sql`v.transaction_date <= ${active.endDate}::date`);
  if (active.storeIds.length) conditions.push(sql`v.store_id = ANY(${active.storeIds}::bigint[])`);
  if (active.productCategories.length) conditions.push(sql`v.product_category = ANY(${active.productCategories}::text[])`);
  if (active.productTypes.length) conditions.push(sql`v.product_type = ANY(${active.productTypes}::text[])`);
  if (active.productIds.length) conditions.push(sql`v.product_id = ANY(${active.productIds}::bigint[])`);
  if (active.dayOfWeeks.length) conditions.push(sql`v.day_of_week = ANY(${active.dayOfWeeks}::smallint[])`);
  if (active.dayType) conditions.push(sql`v.is_weekend = ${active.dayType === "weekend"}`);
  if (active.hours.length) conditions.push(sql`v.hour = ANY(${active.hours}::smallint[])`);
  if (active.timePeriods.length) conditions.push(sql`v.time_period = ANY(${active.timePeriods}::text[])`);

  return conditions.length ? sql`WHERE ${sql` AND `.join(conditions)}` : sql``;
}

function omitDimension(filters: AnalyticsFilters, dimension: FilterDimension): AnalyticsFilters {
  const copy = { ...filters };
  if (dimension === "startDate" || dimension === "endDate") {
    delete copy.startDate;
    delete copy.endDate;
  } else if (dimension === "dayType") {
    delete copy.dayType;
  } else if (dimension === "dayOfWeeks") {
    copy.dayOfWeeks = [];
  } else {
    copy[dimension] = [] as never;
  }
  return copy;
}

export function rangeFilters(filters: AnalyticsFilters, range: { startDate: string; endDate: string }): AnalyticsFilters {
  return { ...filters, startDate: range.startDate, endDate: range.endDate };
}
