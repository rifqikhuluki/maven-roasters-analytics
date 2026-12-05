import "server-only";

import { getCategoryMetrics, getMetricSummary, getMonthlyRevenueTrend, getRecentTransactions, getStoreMetrics } from "@/lib/repositories/overview.repository";
import { getTopProduct } from "@/lib/repositories/overview.repository";
import { createAnalyticsContext, getLatestFullMonthGrowth } from "@/lib/services/shared";

export async function getOverviewService(input: unknown = {}) {
  const { sql, filters, metadata, range } = await createAnalyticsContext(input);
  if (!range) {
    return {
      coverage: metadata.globalCoverage,
      metrics: await getMetricSummary(sql, filters, null),
      growth: null,
      monthlyRevenue: [],
      categories: [],
      stores: [],
      topProductByRevenue: null,
      topProductByQuantity: null,
      recentTransactions: [],
      insights: [],
    };
  }
  const [metrics, growth, monthlyRevenue, categories, stores, topProductByRevenue, topProductByQuantity, recentTransactions] = await Promise.all([
    getMetricSummary(sql, filters, range),
    getLatestFullMonthGrowth(sql, filters, metadata.globalCoverage),
    getMonthlyRevenueTrend(sql, filters, range),
    getCategoryMetrics(sql, filters),
    getStoreMetrics(sql, filters, range),
    getTopProduct(sql, filters, "revenue"),
    getTopProduct(sql, filters, "quantity"),
    getRecentTransactions(sql, filters, 10),
  ]);
  const insights = [
    categories[0] ? `Kategori dengan revenue tertinggi pada filter ini adalah ${categories[0].productCategory} (${categories[0].revenue}).` : null,
    stores[0] ? `Cabang dengan revenue tertinggi pada filter ini adalah ${stores[0].storeLocation} (${stores[0].revenue}).` : null,
    growth?.status === "available" ? `Revenue bulan penuh terbaru berubah ${growth.growthPercent}% dibanding bulan kalender sebelumnya.` : null,
  ].filter((item): item is string => item !== null);
  return { coverage: metadata.globalCoverage, filteredCoverage: metadata.filteredCoverage, range, metrics, growth, monthlyRevenue, categories, stores, topProductByRevenue, topProductByQuantity, recentTransactions, insights };
}
