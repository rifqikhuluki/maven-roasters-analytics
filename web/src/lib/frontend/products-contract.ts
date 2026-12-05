import { z } from "zod";

const decimalString = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const integerString = z.string().regex(/^\d+$/);

const rankedProductSchema = z.object({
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

const productCategorySchema = z.object({
  productCategory: z.string(),
  transactions: integerString,
  quantity: integerString,
  revenue: decimalString,
  contributionPercent: decimalString,
});

const productTypeSchema = z.object({
  productType: z.string(),
  transactions: integerString,
  quantity: integerString,
  revenue: decimalString,
  contributionPercent: decimalString,
});

const paretoProductSchema = z.object({
  productId: integerString,
  productDetail: z.string(),
  revenue: decimalString,
  contributionPercent: decimalString.nullable(),
  cumulativeRevenue: decimalString,
  cumulativeContributionPercent: decimalString.nullable(),
  revenueBefore: decimalString,
  abcClass: z.enum(["A", "B", "C"]),
  rank: z.number().int().positive(),
});

const timeSeriesPointSchema = z.object({
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodLabel: z.string(),
  revenue: decimalString,
  transactions: integerString,
  quantity: integerString,
});

export const productsResponseSchema = z.object({
  data: z.object({
    activeProducts: integerString,
    bestSellingProduct: rankedProductSchema.nullable(),
    highestRevenueProduct: rankedProductSchema.nullable(),
    categories: z.array(productCategorySchema),
    productTypes: z.array(productTypeSchema),
    revenueRankings: z.array(rankedProductSchema),
    quantityRankings: z.array(rankedProductSchema),
    bottomProducts: z.array(rankedProductSchema),
    performance: z.array(rankedProductSchema),
    pareto: z.object({
      products: z.array(paretoProductSchema),
      classCounts: z.object({ A: z.number().int().nonnegative(), B: z.number().int().nonnegative(), C: z.number().int().nonnegative() }),
      productCountTo80Percent: z.number().int().positive().nullable(),
    }),
    mixByStore: z.array(z.object({
      store_id: integerString,
      store_location: z.string(),
      product_category: z.string(),
      revenue: decimalString,
      quantity: integerString,
    })),
    productTrend: z.array(timeSeriesPointSchema),
  }),
});

export type ProductsData = z.infer<typeof productsResponseSchema>["data"];
