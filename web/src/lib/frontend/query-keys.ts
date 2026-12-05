import type { QueryClient } from "@tanstack/react-query";
import { sharedFilterKeys } from "./filters";

export function canonicalFilterSearch(search: string): string {
  const source = new URLSearchParams(search);
  const normalized = new URLSearchParams();

  for (const key of sharedFilterKeys) {
    const values = source.getAll(key);
    if (key === "startDate" || key === "endDate" || key === "dayType") {
      // Preserve duplicate singleton values so the API can return its documented 400.
      for (const value of [...values].sort()) normalized.append(key, value);
    } else {
      for (const value of [...new Set(values)].sort()) normalized.append(key, value);
    }
  }

  return normalized.toString();
}

export const queryKeys = {
  filters: (search: string) => ["filters", canonicalFilterSearch(search)] as const,
  overview: (search: string) => ["overview", canonicalFilterSearch(search)] as const,
  sales: (search: string) => ["sales", canonicalFilterSearch(search)] as const,
  products: (search: string, rankingLimit: number) => ["products", canonicalFilterSearch(search), rankingLimit] as const,
  stores: (search: string) => ["stores", canonicalFilterSearch(search)] as const,
  operations: (search: string, rankingLimit: number) => ["operations", canonicalFilterSearch(search), rankingLimit] as const,
  transactions: (input: { filters: string; page: number; pageSize: number; search: string; sortBy: string; sortDirection: string }) => ["transactions", canonicalFilterSearch(input.filters), input.page, input.pageSize, input.search, input.sortBy, input.sortDirection] as const,
  transactionDetail: (transactionId: string) => ["transaction-detail", transactionId] as const,
};

export async function invalidateDashboardQueries(queryClient: QueryClient): Promise<void> {
  const prefixes = [
    ["filters"], ["overview"], ["sales"], ["products"], ["stores"],
    ["operations"], ["transactions"], ["transaction-detail"],
  ] as const;

  await Promise.all(prefixes.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
