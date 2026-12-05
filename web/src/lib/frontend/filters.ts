import { z } from "zod";

export const sharedFilterKeys = [
  "startDate",
  "endDate",
  "storeId",
  "category",
  "productType",
  "productId",
  "dayOfWeek",
  "dayType",
  "hour",
  "timePeriod",
] as const;

const filterOptionSchema = z.object({
  value: z.union([z.string(), z.number()]),
  label: z.string(),
});

export const filterMetadataResponseSchema = z.object({
  data: z.object({
    globalCoverage: z.object({
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      transactionCount: z.string(),
    }),
    filters: z.object({
      stores: z.array(filterOptionSchema),
      categories: z.array(filterOptionSchema),
      productTypes: z.array(filterOptionSchema),
      products: z.array(filterOptionSchema),
      weekdays: z.array(filterOptionSchema),
      hours: z.array(filterOptionSchema),
      timePeriods: z.array(filterOptionSchema),
    }),
  }),
});

export type FilterMetadata = z.infer<typeof filterMetadataResponseSchema>["data"];

export type GlobalFilterDraft = {
  startDate: string;
  endDate: string;
  storeIds: string[];
  categories: string[];
  productTypes: string[];
  productIds: string[];
  dayOfWeeks: string[];
  dayType: "" | "weekday" | "weekend";
  hours: string[];
  timePeriods: string[];
};

export function readGlobalFilterDraft(params: URLSearchParams): GlobalFilterDraft {
  const dayType = params.get("dayType");

  return {
    startDate: params.get("startDate") ?? "",
    endDate: params.get("endDate") ?? "",
    storeIds: params.getAll("storeId"),
    categories: params.getAll("category"),
    productTypes: params.getAll("productType"),
    productIds: params.getAll("productId"),
    dayOfWeeks: params.getAll("dayOfWeek"),
    dayType: dayType === "weekday" || dayType === "weekend" ? dayType : "",
    hours: params.getAll("hour"),
    timePeriods: params.getAll("timePeriod"),
  };
}

export function updateGlobalFilterSearch(
  currentSearch: string,
  draft: GlobalFilterDraft,
): string {
  const params = new URLSearchParams(currentSearch);

  for (const key of sharedFilterKeys) params.delete(key);
  params.delete("page");

  if (draft.startDate) params.set("startDate", draft.startDate);
  if (draft.endDate) params.set("endDate", draft.endDate);
  for (const storeId of [...new Set(draft.storeIds)].sort()) params.append("storeId", storeId);
  for (const category of [...new Set(draft.categories)].sort()) params.append("category", category);
  for (const productType of [...new Set(draft.productTypes)].sort()) params.append("productType", productType);
  for (const productId of [...new Set(draft.productIds)].sort()) params.append("productId", productId);
  for (const dayOfWeek of [...new Set(draft.dayOfWeeks)].sort()) params.append("dayOfWeek", dayOfWeek);
  if (draft.dayType) params.set("dayType", draft.dayType);
  for (const hour of [...new Set(draft.hours)].sort()) params.append("hour", hour);
  for (const period of [...new Set(draft.timePeriods)].sort()) params.append("timePeriod", period);

  return params.toString();
}

export function dashboardHref(pathname: string, currentSearch: string): string {
  const source = new URLSearchParams(currentSearch);
  const target = new URLSearchParams();

  for (const key of sharedFilterKeys) {
    for (const value of source.getAll(key)) target.append(key, value);
  }

  const search = target.toString();
  return search ? `${pathname}?${search}` : pathname;
}
