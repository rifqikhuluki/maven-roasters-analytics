import "server-only";

import { z } from "zod";
import { analyticsFilterSchema, transactionQuerySchema } from "@/lib/analytics/filters";
import type { AnalyticsFilters } from "@/types/analytics";

const multiValueParameters = new Set([
  "storeId", "category", "productType", "productId", "dayOfWeek", "hour", "timePeriod",
]);
const filterParameters = new Set([
  "startDate", "endDate", "storeId", "category", "productType", "productId", "dayOfWeek",
  "dayType", "hour", "timePeriod",
]);
const transactionParameters = new Set(["page", "pageSize", "search", "sortBy", "sortDirection"]);

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    status: number,
    code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export type ParsedApiQuery = {
  filters: AnalyticsFilters;
  transactions: z.infer<typeof transactionQuerySchema>;
};

function readQuery(request: Request, allowTransactions: boolean, allowRankingLimit: boolean): ParsedApiQuery {
  const params = new URL(request.url).searchParams;
  const allowed = new Set([...filterParameters, ...(allowTransactions ? transactionParameters : []), ...(allowRankingLimit ? ["rankingLimit"] : [])]);
  const unknown = [...new Set([...params.keys()].filter((key) => !allowed.has(key)))];
  if (unknown.length) {
    throw new ApiRequestError(400, "VALIDATION_ERROR", `Unknown query parameter: ${unknown.join(", ")}.`);
  }

  const rawFilters: Record<string, unknown> = {};
  for (const key of allowed) {
    if (transactionParameters.has(key)) continue;
    const values = params.getAll(key);
    if (!values.length) continue;
    if (values.length > 1 && !multiValueParameters.has(key)) {
      throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} must occur at most once.`);
    }
    const value: string | string[] = multiValueParameters.has(key) ? values : values[0];
    if (key === "dayOfWeek" || key === "hour" || key === "rankingLimit") {
      const numericValues = (Array.isArray(value) ? value : [value]).map((item) => {
        if (!/^-?\d+$/.test(item)) {
          throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} must be an integer.`);
        }
        const parsed = Number(item);
        if (!Number.isSafeInteger(parsed)) {
          throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} is outside the supported range.`);
        }
        return parsed;
      });
      const mappedKey = key === "dayOfWeek" ? "dayOfWeeks" : key === "hour" ? "hours" : key;
      rawFilters[mappedKey] = Array.isArray(value) ? numericValues : numericValues[0];
    } else {
      const normalizedKey = key === "storeId" ? "storeIds"
        : key === "category" ? "productCategories"
        : key === "productType" ? "productTypes"
        : key === "productId" ? "productIds"
        : key === "dayType" ? "dayType"
        : key === "timePeriod" ? "timePeriods"
        : key;
      rawFilters[normalizedKey] = value;
    }
  }

  const filterResult = analyticsFilterSchema.safeParse(rawFilters);
  if (!filterResult.success) {
    throw new ApiRequestError(400, "VALIDATION_ERROR", "Invalid analytics filter parameters.");
  }

  const rawTransactions: Record<string, unknown> = {};
  for (const key of transactionParameters) {
    const values = params.getAll(key);
    if (!values.length) continue;
    if (values.length !== 1) {
      throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} must occur at most once.`);
    }
    const value = values[0];
    if (key === "page" || key === "pageSize") {
      if (!/^\d+$/.test(value)) throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} must be an integer.`);
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) throw new ApiRequestError(400, "VALIDATION_ERROR", `Query parameter ${key} is outside the supported range.`);
      rawTransactions[key] = parsed;
    } else {
      rawTransactions[key] = value;
    }
  }
  const transactionResult = transactionQuerySchema.safeParse(rawTransactions);
  if (!transactionResult.success) {
    throw new ApiRequestError(400, "VALIDATION_ERROR", "Invalid transaction query parameters.");
  }
  return { filters: filterResult.data, transactions: transactionResult.data };
}

export function parseApiQuery(request: Request, allowTransactions = false, allowRankingLimit = false): ParsedApiQuery {
  return readQuery(request, allowTransactions, allowRankingLimit);
}

export function successResponse<T>(data: T, meta?: Record<string, unknown>, headers?: HeadersInit): Response {
  const body = JSON.stringify({ data: jsonSafe(data), ...(meta ? { meta: jsonSafe(meta) } : {}) });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export function errorResponse(error: unknown): Response {
  let known: ApiRequestError;
  if (error instanceof ApiRequestError) {
    known = error;
  } else if (error instanceof z.ZodError) {
    known = new ApiRequestError(400, "VALIDATION_ERROR", "Invalid request parameters.");
  } else if (error instanceof Error && error.constructor.name === "PostgresError") {
    known = new ApiRequestError(503, "DATABASE_UNAVAILABLE", "The requested data is temporarily unavailable.");
  } else {
    known = new ApiRequestError(500, "INTERNAL_ERROR", "The request could not be completed.");
  }
  const body = JSON.stringify({ error: { code: known.code, message: known.message, details: [] } });
  return new Response(body, {
    status: known.status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function notFoundResponse(): Response {
  return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Transaction was not found.", details: [] } }), {
    status: 404,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, jsonSafe(item)]));
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}
