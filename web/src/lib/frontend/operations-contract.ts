import { z } from "zod";

const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const integer = z.string().regex(/^\d+$/);
const nullableDecimal = decimal.nullable();

const metricSummary = z.object({
  revenue: decimal,
  transactions: integer,
  quantity: integer,
  averageTransactionValue: nullableDecimal,
  averageUnitsPerTransaction: nullableDecimal,
  averageDailyRevenue: nullableDecimal,
  averageDailyTransactions: nullableDecimal,
  activeProducts: integer,
  calendarDays: integer.nullable(),
});

const weekday = z.object({
  day_of_week: z.number().int().min(1).max(7),
  day_name: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
  transactions: integer,
  quantity: integer,
  revenue: decimal,
  calendar_days: integer,
  average_daily_transactions: nullableDecimal,
  average_daily_quantity: nullableDecimal,
  average_daily_revenue: nullableDecimal,
});

const hourMetric = z.object({
  hour: z.number().int().min(0).max(23),
  transactions: integer,
  quantity: integer,
  revenue: decimal,
});

const storeHour = z.object({
  store_id: integer,
  store_location: z.string(),
  hour: z.number().int().min(0).max(23),
  transactions: integer,
  revenue: decimal,
  rank: z.number().int().positive(),
});

export const operationsResponseSchema = z.object({
  data: z.object({
    range: z.object({ startDate: z.string(), endDate: z.string() }).nullable(),
    metrics: metricSummary,
    peakHour: hourMetric.nullable(),
    busiestDay: weekday.nullable(),
    hourly: z.array(hourMetric),
    weekdays: z.array(weekday),
    weekdayWeekend: z.array(z.object({
      day_type: z.enum(["Weekday", "Weekend"]),
      transactions: integer,
      quantity: integer,
      revenue: decimal,
      calendar_days: integer,
      average_daily_transactions: nullableDecimal,
      average_daily_quantity: nullableDecimal,
      average_daily_revenue: nullableDecimal,
    })),
    timePeriods: z.array(z.object({
      time_period: z.enum(["Morning", "Afternoon", "Evening", "Other"]),
      transactions: integer,
      quantity: integer,
      revenue: decimal,
      context_revenue: decimal,
      contribution_percent: nullableDecimal,
    })),
    dayHour: z.array(z.object({
      day_of_week: z.number().int().min(1).max(7),
      day_name: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
      hour: z.number().int().min(0).max(23),
      transactions: integer,
      quantity: integer,
      revenue: decimal,
    })),
    categoryByDay: z.array(z.object({
      product_category: z.string(),
      day_of_week: z.number().int().min(1).max(7),
      day_name: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
      transactions: integer,
      quantity: integer,
      revenue: decimal,
    })),
    productsByHour: z.array(z.object({
      product_id: integer,
      product_detail: z.string(),
      hour: z.number().int().min(0).max(23),
      transactions: integer,
      quantity: integer,
      revenue: decimal,
    })),
    storePeakHours: z.array(storeHour),
    demandBasedInsights: z.array(z.string()),
  }),
});

export type OperationsData = z.infer<typeof operationsResponseSchema>["data"];
