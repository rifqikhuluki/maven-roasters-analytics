import { getStoresService } from "@/lib/services/stores.service";
import { errorResponse, parseApiQuery, successResponse } from "@/lib/api/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const { filters } = parseApiQuery(request);
    const data = await getStoresService(filters);
    return successResponse(data, { filtersApplied: filters });
  } catch (error) {
    return errorResponse(error);
  }
}
