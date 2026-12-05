import test from "node:test";
import assert from "node:assert/strict";
import { parseAnalyticsFilters, transactionQuerySchema, escapeLikeLiteral } from "../src/lib/analytics/filters.ts";
import { addCalendarDays, calendarDayCount, comparisonRange, isoWeekLabel, latestFullCoveredMonth } from "../src/lib/analytics/periods.ts";
import { compareDecimalStrings, decimalRatio, moneyChange, revenueContributionPercent, revenueGrowthPercent } from "../src/lib/analytics/metrics.ts";

test("filter parser accepts dynamic dates and values while rejecting malformed or unsafe input", () => {
  const parsed = parseAnalyticsFilters({ startDate: "2024-02-29", endDate: "2025-01-01", storeIds: ["9123"], productIds: ["999999"], granularity: "week", rankingLimit: 25 });
  assert.equal(parsed.startDate, "2024-02-29");
  assert.equal(parsed.granularity, "week");
  assert.equal(parsed.rankingLimit, 25);
  assert.throws(() => parseAnalyticsFilters({ startDate: "2023-02-29" }));
  assert.throws(() => parseAnalyticsFilters({ startDate: "2024-01-02", endDate: "2024-01-01" }));
  assert.throws(() => parseAnalyticsFilters({ storeIds: ["1; DROP SCHEMA analytics"] }));
  assert.throws(() => parseAnalyticsFilters({ hours: [24] }));
  assert.throws(() => parseAnalyticsFilters({ unexpected: true }));
});

test("dynamic period helpers cover month, leap year, and ISO week-year boundaries", () => {
  assert.equal(addCalendarDays("2024-02-28", 1), "2024-02-29");
  assert.equal(addCalendarDays("2024-02-29", 1), "2024-03-01");
  assert.equal(isoWeekLabel("2021-01-01"), "2020-W53");
  assert.deepEqual(comparisonRange({ startDate: "2024-03-01", endDate: "2024-03-31" }), { startDate: "2024-02-01", endDate: "2024-02-29" });
  assert.deepEqual(comparisonRange({ startDate: "2024-03-10", endDate: "2024-03-12" }), { startDate: "2024-03-07", endDate: "2024-03-09" });
  assert.equal(calendarDayCount({ startDate: "2024-02-01", endDate: "2024-02-29" }), 29);
  assert.deepEqual(latestFullCoveredMonth({ startDate: "2023-01-15", endDate: "2023-06-30" }), { startDate: "2023-06-01", endDate: "2023-06-30" });
});

test("money and ratios use exact decimal arithmetic with explicit denominator behavior", () => {
  assert.equal(moneyChange("166485.88", "156727.76"), "9758.12");
  assert.equal(revenueGrowthPercent("166485.88", "156727.76"), "6.226159");
  assert.equal(revenueContributionPercent("0.10", "0.30"), "33.333333");
  assert.equal(decimalRatio("698812.33", "149116"), "4.686367");
  assert.equal(revenueGrowthPercent("1.00", "0.00"), null);
  assert.equal(compareDecimalStrings("1000000000000000000.01", "1000000000000000000.00"), 1);
});

test("transaction explorer validates paging and safely escapes literal search characters", () => {
  assert.equal(transactionQuerySchema.parse({ page: 2, pageSize: 50, sortBy: "revenue", sortDirection: "asc" }).pageSize, 50);
  assert.throws(() => transactionQuerySchema.parse({ sortBy: "transaction_id; DROP TABLE analytics.fact_transactions" }));
  assert.throws(() => transactionQuerySchema.parse({ pageSize: 500 }));
  assert.equal(escapeLikeLiteral("50%_\\ test"), "50\\%\\_\\\\ test");
});
