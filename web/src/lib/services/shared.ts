import "server-only";

import { getDatabase } from "@/lib/db/client";
import { parseAnalyticsFilters } from "@/lib/analytics/filters";
import { comparisonRange, latestFullCoveredMonth, resolveEffectiveDateRange } from "@/lib/analytics/periods";
import { moneyChange, revenueGrowthPercent } from "@/lib/analytics/metrics";
import { getGlobalCoverage, getDatasetMetadata } from "@/lib/repositories/metadata.repository";
import { getRevenueForRange } from "@/lib/repositories/overview.repository";
import type { AnalyticsFilters, DateRange, RevenueGrowth } from "@/types/analytics";

export async function createAnalyticsContext(input: unknown) {
  const filters = parseAnalyticsFilters(input);
  const sql = await getDatabase();
  const metadata = await getDatasetMetadata(sql, filters);
  const range = resolveEffectiveDateRange(filters, metadata.globalCoverage);
  return { sql, filters, metadata, range };
}

function rangeIsCovered(range: DateRange, coverage: { startDate: string | null; endDate: string | null }): boolean {
  return Boolean(coverage.startDate && coverage.endDate && range.startDate >= coverage.startDate && range.endDate <= coverage.endDate);
}

export async function getRevenueGrowth(
  sql: Awaited<ReturnType<typeof getDatabase>>,
  filters: AnalyticsFilters,
  currentPeriod: DateRange,
  coverage: { startDate: string | null; endDate: string | null },
): Promise<RevenueGrowth> {
  const priorPeriod = comparisonRange(currentPeriod);
  const [currentRevenue, comparisonRevenue] = await Promise.all([
    getRevenueForRange(sql, filters, currentPeriod),
    rangeIsCovered(priorPeriod, coverage) ? getRevenueForRange(sql, filters, priorPeriod) : Promise.resolve(null),
  ]);
  if (comparisonRevenue === null) {
    return { currentPeriod, comparisonPeriod: priorPeriod, currentRevenue, comparisonRevenue: null, revenueChange: null, growthPercent: null, status: "comparison_unavailable" };
  }
  const growth = revenueGrowthPercent(currentRevenue, comparisonRevenue);
  if (growth === null) {
    return { currentPeriod, comparisonPeriod: priorPeriod, currentRevenue, comparisonRevenue, revenueChange: null, growthPercent: null, status: "zero_denominator" };
  }
  return {
    currentPeriod,
    comparisonPeriod: priorPeriod,
    currentRevenue,
    comparisonRevenue,
    revenueChange: moneyChange(currentRevenue, comparisonRevenue),
    growthPercent: growth,
    status: "available",
  };
}

export async function getLatestFullMonthGrowth(
  sql: Awaited<ReturnType<typeof getDatabase>>,
  filters: AnalyticsFilters,
  coverage: { startDate: string | null; endDate: string | null },
): Promise<RevenueGrowth | null> {
  const current = latestFullCoveredMonth(coverage);
  if (!current) return null;
  return getRevenueGrowth(sql, filters, current, coverage);
}

export async function loadUnfilteredGlobalCoverage() {
  const sql = await getDatabase();
  return getGlobalCoverage(sql);
}

export { getDatasetMetadata };
