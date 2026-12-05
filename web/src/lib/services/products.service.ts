import "server-only";

import { getCategoryMetrics } from "@/lib/repositories/overview.repository";
import { getBottomProducts, getProductMixByStore, getProductPareto, getProductPerformance, getProductQuantityRankings, getProductRankings, getProductTrend, getProductTypePerformance } from "@/lib/repositories/products.repository";
import { createAnalyticsContext } from "@/lib/services/shared";

export async function getProductsService(input: unknown = {}) {
  const { sql, filters, range } = await createAnalyticsContext(input);
  const [performance, categories, types, revenueRankings, quantityRankings, bottomProducts, pareto, mixByStore, productTrend] = await Promise.all([
    getProductPerformance(sql, filters),
    getCategoryMetrics(sql, filters),
    getProductTypePerformance(sql, filters),
    getProductRankings(sql, filters, filters.rankingLimit),
    getProductQuantityRankings(sql, filters, filters.rankingLimit),
    getBottomProducts(sql, filters, filters.rankingLimit),
    getProductPareto(sql, filters),
    getProductMixByStore(sql, filters),
    range ? getProductTrend(sql, filters, range) : Promise.resolve([]),
  ]);
  const bestSellingProduct = [...performance].sort((a, b) => BigInt(b.quantity) === BigInt(a.quantity) ? BigInt(a.productId) < BigInt(b.productId) ? -1 : 1 : BigInt(b.quantity) > BigInt(a.quantity) ? 1 : -1)[0] ?? null;
  return {
    activeProducts: String(performance.length),
    bestSellingProduct,
    highestRevenueProduct: revenueRankings[0] ?? null,
    categories,
    productTypes: types,
    revenueRankings,
    quantityRankings,
    bottomProducts,
    performance,
    pareto,
    mixByStore,
    productTrend,
  };
}
