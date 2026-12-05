import { z } from "zod";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const integerString = z.string().regex(/^\d+$/);
const nullableDecimal = decimalString.nullable();

const summarySchema = z.object({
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

const storeMetricSchema = z.object({
  storeId: integerString,
  storeLocation: z.string(),
  transactions: integerString,
  quantity: integerString,
  revenue: decimalString,
  contributionPercent: decimalString,
  averageTransactionValue: nullableDecimal,
  averageUnitsPerTransaction: nullableDecimal,
  averageDailyRevenue: nullableDecimal,
  averageDailyTransactions: nullableDecimal,
  revenueRank: z.number().int().positive(),
});

const storeTrendSchema = z.object({
  storeId: integerString,
  storeLocation: z.string(),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodLabel: z.string(),
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
});

export const storesResponseSchema = z.object({
  data: z.object({
    range: z.object({ startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable(),
    summary: summarySchema,
    stores: z.array(storeMetricSchema),
    categoryPerformance: z.array(z.object({
      store_id: integerString,
      store_location: z.string(),
      product_category: z.string(),
      revenue: decimalString,
      transactions: integerString,
      quantity: integerString,
    })),
    peakHours: z.array(z.object({
      store_id: integerString,
      store_location: z.string(),
      hour: z.number().int().min(0).max(23),
      transactions: integerString,
      revenue: decimalString,
      rank: z.number().int().positive(),
    })),
    revenueTrend: z.array(storeTrendSchema),
  }),
});

export type StoresData = z.infer<typeof storesResponseSchema>["data"];
export type StoreComparisonMetric = "revenue" | "transactions" | "quantity" | "averageTransactionValue";
