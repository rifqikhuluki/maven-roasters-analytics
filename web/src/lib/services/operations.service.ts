import "server-only";

import { getMetricSummary } from "@/lib/repositories/overview.repository";
import { getCategoryDemandByDay, getDayHourHeatmap, getDayOfWeekDistribution, getHourlyDistribution, getProductDemandByHour, getTimePeriodPerformance, getWeekdayWeekendSummary } from "@/lib/repositories/operations.repository";
import { getStorePeakHours } from "@/lib/repositories/stores.repository";
import { createAnalyticsContext } from "@/lib/services/shared";

export async function getOperationsService(input: unknown = {}) {
  const { sql, filters, range } = await createAnalyticsContext(input);
  const [metrics, hourly, weekdays, weekdayWeekend, timePeriods, dayHour, categoryByDay, productsByHour, storePeakHours] = await Promise.all([
    getMetricSummary(sql, filters, range),
    getHourlyDistribution(sql, filters),
    range ? getDayOfWeekDistribution(sql, filters, range) : Promise.resolve([]),
    range ? getWeekdayWeekendSummary(sql, filters, range) : Promise.resolve([]),
    getTimePeriodPerformance(sql, filters),
    getDayHourHeatmap(sql, filters),
    getCategoryDemandByDay(sql, filters),
    getProductDemandByHour(sql, filters, filters.rankingLimit),
    getStorePeakHours(sql, filters),
  ]);
  const peakHour = [...hourly].sort((a, b) => BigInt(b.transactions) > BigInt(a.transactions) ? 1 : BigInt(b.transactions) < BigInt(a.transactions) ? -1 : a.hour - b.hour)[0] ?? null;
  const busiestDay = [...weekdays].sort((a, b) => {
    const left = a.average_daily_transactions ?? "0";
    const right = b.average_daily_transactions ?? "0";
    const rightParts = right.split(".");
    const leftParts = left.split(".");
    const maxScale = Math.max(rightParts[1]?.length ?? 0, leftParts[1]?.length ?? 0);
    const rightScaled = BigInt(rightParts[0]) * BigInt(10) ** BigInt(maxScale) + BigInt((rightParts[1] ?? "").padEnd(maxScale, "0") || "0");
    const leftScaled = BigInt(leftParts[0]) * BigInt(10) ** BigInt(maxScale) + BigInt((leftParts[1] ?? "").padEnd(maxScale, "0") || "0");
    return (rightScaled > leftScaled ? 1 : rightScaled < leftScaled ? -1 : 0) || a.day_of_week - b.day_of_week;
  })[0] ?? null;
  const insights = [
    peakHour && BigInt(peakHour.transactions) > BigInt(0) ? `Puncak transaksi pada jam ${String(peakHour.hour).padStart(2, "0")}:00 berdasarkan ${peakHour.transactions} transaksi.` : null,
    busiestDay && busiestDay.transactions !== "0" ? `${busiestDay.day_name} memiliki rata-rata transaksi harian tertinggi dalam rentang ini.` : null,
  ].filter((item): item is string => item !== null);
  return { range, metrics, peakHour, busiestDay, hourly, weekdays, weekdayWeekend, timePeriods, dayHour, categoryByDay, productsByHour, storePeakHours, demandBasedInsights: insights };
}
