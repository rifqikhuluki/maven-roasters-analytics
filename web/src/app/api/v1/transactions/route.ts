import { errorResponse, parseApiQuery, successResponse } from "@/lib/api/http";
import { getTransactionsService } from "@/lib/services/transactions.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const { filters, transactions } = parseApiQuery(request, true);
    const data = await getTransactionsService({ ...transactions, filters });
    const { filtersApplied, ...page } = data;
    return successResponse(page, { filtersApplied, pagination: { page: page.page, pageSize: page.pageSize, totalItems: page.totalItems, totalPages: page.totalPages, hasNextPage: page.hasNextPage, hasPreviousPage: page.hasPreviousPage } });
  } catch (error) {
    return errorResponse(error);
  }
}
