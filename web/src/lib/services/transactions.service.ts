import "server-only";

import { transactionQuerySchema, parseAnalyticsFilters } from "@/lib/analytics/filters";
import { getTransactions, getTransactionDetail } from "@/lib/repositories/transactions.repository";
import { getDatabase } from "@/lib/db/client";

export async function getTransactionsService(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Transaction query must be an object.");
  const values = input as Record<string, unknown>;
  const filters = parseAnalyticsFilters(values.filters ?? {});
  const query = transactionQuerySchema.parse({
    page: values.page,
    pageSize: values.pageSize,
    search: values.search,
    sortBy: values.sortBy,
    sortDirection: values.sortDirection,
  });
  const sql = await getDatabase();
  const page = await getTransactions(sql, filters, query);
  return { ...page, filtersApplied: filters };
}

export async function getTransactionDetailService(transactionIdInput: unknown) {
  const idSchema = /^([1-9]\d{0,18})$/;
  if (typeof transactionIdInput !== "string" || !idSchema.test(transactionIdInput) || BigInt(transactionIdInput) > BigInt("9223372036854775807")) {
    throw new Error("transactionId must be a positive PostgreSQL BIGINT value.");
  }
  const sql = await getDatabase();
  return getTransactionDetail(sql, transactionIdInput);
}
