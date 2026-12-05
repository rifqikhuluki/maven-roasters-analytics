import { z } from "zod";

const id = z.string().regex(/^[1-9]\d{0,18}$/);
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const timePeriod = z.enum(["Morning", "Afternoon", "Evening", "Other"]);

export const transactionRowSchema = z.object({
  transactionId: id,
  transactionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  transactionTime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/),
  transactionQty: z.number().int().positive(),
  storeId: id,
  storeLocation: z.string(),
  productId: id,
  unitPrice: decimal,
  productCategory: z.string(),
  productType: z.string(),
  productDetail: z.string(),
  revenue: decimal,
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  yearMonth: z.string().regex(/^\d{4}-\d{2}$/),
  quarter: z.number().int().min(1).max(4),
  week: z.string().regex(/^\d{4}-W\d{2}$/),
  dayName: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
  dayOfWeek: z.number().int().min(1).max(7),
  isWeekend: z.boolean(),
  hour: z.number().int().min(0).max(23),
  timePeriod,
});

export const transactionsResponseSchema = z.object({
  data: z.object({
    items: z.array(transactionRowSchema),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    totalItems: z.string().regex(/^\d+$/),
    totalPages: z.number().int().min(0),
    hasNextPage: z.boolean(),
    hasPreviousPage: z.boolean(),
  }),
});

export const transactionDetailResponseSchema = z.object({ data: transactionRowSchema });

export type TransactionRowData = z.infer<typeof transactionRowSchema>;
export type TransactionsPageData = z.infer<typeof transactionsResponseSchema>["data"];
