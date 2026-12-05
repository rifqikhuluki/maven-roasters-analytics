import { z } from "zod";

const integerString = z.string().regex(/^\d+$/);
const decimalString = z.string().regex(/^\d+(?:\.\d{1,6})?$/);
const signedDecimalString = z.string().regex(/^-?\d+(?:\.\d{1,6})?$/);
const nullableInteger = integerString.nullable();
const nullableDecimal = decimalString.nullable();
const periodSchema = z.object({ startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

const metricSummarySchema = z.object({
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
  averageTransactionValue: nullableDecimal,
  averageUnitsPerTransaction: nullableDecimal,
  averageDailyRevenue: nullableDecimal,
  averageDailyTransactions: nullableDecimal,
  activeProducts: integerString,
  calendarDays: nullableInteger,
});

const growthSchema = z.object({
  currentPeriod: periodSchema,
  comparisonPeriod: periodSchema,
  currentRevenue: decimalString,
  comparisonRevenue: decimalString.nullable(),
  revenueChange: signedDecimalString.nullable(),
  growthPercent: signedDecimalString.nullable(),
  status: z.enum(["available", "comparison_unavailable", "zero_denominator"]),
}).nullable();

const categorySchema = z.object({
  productCategory: z.string(),
  transactions: integerString,
  quantity: integerString,
  revenue: decimalString,
  contributionPercent: decimalString,
});

const storeSchema = z.object({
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
  revenueRank: z.number().int(),
});

const productSchema = z.object({
  productId: integerString,
  productDetail: z.string(),
  productCategory: z.string(),
  productType: z.string(),
  transactions: integerString,
  quantity: integerString,
  revenue: decimalString,
  revenueContributionPercent: decimalString,
  revenueRank: z.number().int(),
  quantityRank: z.number().int(),
});

const monthlyRevenueSchema = z.object({
  periodStart: z.string(),
  periodLabel: z.string(),
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
  cumulativeRevenue: decimalString.optional(),
});

const recentTransactionSchema = z.object({
  transactionId: integerString,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}:\d{2}$/),
  productDetail: z.string(),
  storeLocation: z.string(),
  quantity: z.number().int(),
  revenue: decimalString,
});

export const overviewResponseSchema = z.object({
  data: z.object({
    coverage: z.object({
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      transactionCount: integerString,
    }),
    filteredCoverage: z.object({
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      transactionCount: integerString,
    }).optional(),
    range: periodSchema.nullable().optional(),
    metrics: metricSummarySchema,
    growth: growthSchema,
    monthlyRevenue: z.array(monthlyRevenueSchema),
    categories: z.array(categorySchema),
    stores: z.array(storeSchema),
    topProductByRevenue: productSchema.nullable(),
    topProductByQuantity: productSchema.nullable(),
    recentTransactions: z.array(recentTransactionSchema),
    insights: z.array(z.string()),
  }),
});

export type OverviewData = z.infer<typeof overviewResponseSchema>["data"];
