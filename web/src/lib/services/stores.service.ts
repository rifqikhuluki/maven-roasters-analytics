import "server-only";

import { getMetricSummary, getStoreMetrics } from "@/lib/repositories/overview.repository";
import { getStoreCategoryPerformance, getStorePeakHours, getStoreRevenueTrend } from "@/lib/repositories/stores.repository";
import { createAnalyticsContext } from "@/lib/services/shared";

export async function getStoresService(input: unknown = {}) {
  const { sql, filters, range } = await createAnalyticsContext(input);
  const [metrics, summary, categoryPerformance, peakHours, revenueTrend] = await Promise.all([
    getStoreMetrics(sql, filters, range),
    getMetricSummary(sql, filters, range),
    getStoreCategoryPerformance(sql, filters),
    getStorePeakHours(sql, filters),
    range ? getStoreRevenueTrend(sql, filters, range) : Promise.resolve([]),
  ]);
  return { range, summary, stores: metrics, categoryPerformance, peakHours, revenueTrend };
}
