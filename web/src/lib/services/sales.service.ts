import "server-only";

import { getMonthlyGrowthSeries, getSalesTimeSeries } from "@/lib/repositories/sales.repository";
import { getMetricSummary } from "@/lib/repositories/overview.repository";
import { createAnalyticsContext, getRevenueGrowth } from "@/lib/services/shared";
import { compareDecimalStrings } from "@/lib/analytics/metrics";

export async function getSalesService(input: unknown = {}) {
  const { sql, filters, metadata, range } = await createAnalyticsContext(input);
  if (!range) return { range: null, metrics: await getMetricSummary(sql, filters, null), daily: [], weekly: [], monthly: [], quarterly: [], monthlyGrowth: [], comparison: null, bestPeriod: null, lowestPeriod: null };
  const [metrics, daily, weekly, monthly, quarterly, monthlyGrowth] = await Promise.all([
    getMetricSummary(sql, filters, range),
    getSalesTimeSeries(sql, filters, range, "day"),
    getSalesTimeSeries(sql, filters, range, "week"),
    getSalesTimeSeries(sql, filters, range, "month"),
    getSalesTimeSeries(sql, filters, range, "quarter"),
    getMonthlyGrowthSeries(sql, filters, range),
  ]);
  const comparison = (filters.startDate !== undefined || filters.endDate !== undefined)
    ? await getRevenueGrowth(sql, filters, range, metadata.globalCoverage)
    : null;
  const nonEmpty = monthly.filter((point) => point.transactions !== "0");
  const compare = (a: (typeof nonEmpty)[number], b: (typeof nonEmpty)[number]) => compareDecimalStrings(a.revenue, b.revenue);
  return {
    range, metrics, daily, weekly, monthly, quarterly, monthlyGrowth, comparison,
    bestPeriod: nonEmpty.length ? [...nonEmpty].sort((a,b) => compare(b,a))[0] : null,
    lowestPeriod: nonEmpty.length ? [...nonEmpty].sort(compare)[0] : null,
  };
}
