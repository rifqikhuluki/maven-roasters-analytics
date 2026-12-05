import { z } from "zod";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const integerString = z.string().regex(/^\d+$/);
const nullableDecimal = decimalString.nullable();

const metricSummarySchema = z.object({
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
  averageTransactionValue: nullableDecimal,
  averageUnitsPerTransaction: nullableDecimal,
  averageDailyRevenue: nullableDecimal,
  averageDailyTransactions: nullableDecimal,
  activeProducts: integerString,
  calendarDays: integerString.nullable(),
});

const timeSeriesPointSchema = z.object({
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodLabel: z.string(),
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
  revenueGrowthPercent: nullableDecimal.optional(),
});

const dateRangeSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const growthSchema = z.object({
  currentPeriod: dateRangeSchema,
  comparisonPeriod: dateRangeSchema,
  currentRevenue: decimalString,
  comparisonRevenue: nullableDecimal,
  revenueChange: nullableDecimal,
  growthPercent: nullableDecimal,
  status: z.enum(["available", "comparison_unavailable", "zero_denominator"]),
});

export const salesResponseSchema = z.object({
  data: z.object({
    range: dateRangeSchema.nullable(),
    metrics: metricSummarySchema,
    daily: z.array(timeSeriesPointSchema),
    weekly: z.array(timeSeriesPointSchema),
    monthly: z.array(timeSeriesPointSchema),
    quarterly: z.array(timeSeriesPointSchema),
    monthlyGrowth: z.array(timeSeriesPointSchema),
    comparison: growthSchema.nullable(),
    bestPeriod: timeSeriesPointSchema.nullable(),
    lowestPeriod: timeSeriesPointSchema.nullable(),
  }),
});

export type SalesData = z.infer<typeof salesResponseSchema>["data"];
export type SalesPeriod = "daily" | "weekly" | "monthly" | "quarterly";
