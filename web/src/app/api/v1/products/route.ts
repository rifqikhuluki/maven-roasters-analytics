import { getProductsService } from "@/lib/services/products.service";
import { errorResponse, parseApiQuery, successResponse } from "@/lib/api/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const { filters } = parseApiQuery(request, false, true);
    const data = await getProductsService(filters);
    return successResponse(data, { filtersApplied: filters });
  } catch (error) {
    return errorResponse(error);
  }
}
