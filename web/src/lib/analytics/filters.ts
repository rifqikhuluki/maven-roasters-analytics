import "server-only";

import { z } from "zod";
import type { AnalyticsFilters, TimePeriod } from "@/types/analytics";

const MAX_BIGINT = BigInt("9223372036854775807");
const idSchema = z.string().regex(/^[1-9]\d{0,18}$/).refine(
  (value) => BigInt(value) <= MAX_BIGINT,
  "Identifier exceeds PostgreSQL BIGINT range.",
);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Date must be a valid ISO calendar date.");

const timePeriodSchema = z.enum(["Morning", "Afternoon", "Evening", "Other"]);
const granularitySchema = z.enum(["day", "week", "month", "quarter"]);
const uniqueArray = <T extends z.ZodType>(schema: T, max: number) =>
  z.array(schema).max(max).refine((items) => new Set(items).size === items.length, "Duplicate filter values are not allowed.");

export const analyticsFilterSchema = z.object({
  startDate: isoDateSchema.optional(),
  endDate: isoDateSchema.optional(),
  storeIds: uniqueArray(idSchema, 100).default([]),
  productCategories: uniqueArray(z.string().trim().min(1).max(100), 100).default([]),
  productTypes: uniqueArray(z.string().trim().min(1).max(150), 200).default([]),
  productIds: uniqueArray(idSchema, 500).default([]),
  dayOfWeeks: uniqueArray(z.number().int().min(1).max(7), 7).default([]),
  dayType: z.enum(["weekday", "weekend"]).optional(),
  hours: uniqueArray(z.number().int().min(0).max(23), 24).default([]),
  timePeriods: uniqueArray(timePeriodSchema, 4).default([]),
  granularity: granularitySchema.default("day"),
  rankingLimit: z.number().int().min(1).max(100).default(10),
}).strict().superRefine((value, context) => {
  if (value.startDate && value.endDate && value.startDate > value.endDate) {
    context.addIssue({ code: "custom", path: ["endDate"], message: "End date must not precede start date." });
  }
});

export type RawAnalyticsFilters = z.input<typeof analyticsFilterSchema>;
export type FilterDimension = keyof Pick<AnalyticsFilters,
  "startDate" | "endDate" | "storeIds" | "productCategories" | "productTypes" | "productIds" | "dayOfWeeks" | "dayType" | "hours" | "timePeriods"
>;

export const emptyFilters: AnalyticsFilters = analyticsFilterSchema.parse({});

export function parseAnalyticsFilters(input: unknown): AnalyticsFilters {
  return analyticsFilterSchema.parse(input);
}

export function omitFilterDimension(filters: AnalyticsFilters, dimension: FilterDimension): AnalyticsFilters {
  const copy = { ...filters };
  if (dimension === "startDate" || dimension === "endDate") {
    delete copy.startDate;
    delete copy.endDate;
  } else if (dimension === "dayType") {
    delete copy.dayType;
  } else if (dimension === "storeIds" || dimension === "productCategories" || dimension === "productTypes" || dimension === "productIds" || dimension === "dayOfWeeks" || dimension === "hours" || dimension === "timePeriods") {
    copy[dimension] = [] as never;
  }
  return copy;
}

export function normalizeTimePeriods(values: readonly string[]): TimePeriod[] {
  return values.filter((value): value is TimePeriod => timePeriodSchema.safeParse(value).success);
}

export const transactionQuerySchema = z.object({
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(100).optional(),
  sortBy: z.enum([
    "transaction_id", "transaction_date", "transaction_time", "transaction_qty",
    "unit_price", "revenue", "store_location", "product_category", "product_type", "product_detail",
  ]).default("transaction_date"),
  sortDirection: z.enum(["asc", "desc"]).default("desc"),
}).strict();

export function escapeLikeLiteral(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}
