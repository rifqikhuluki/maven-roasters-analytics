import { errorResponse, parseApiQuery, ApiRequestError } from "@/lib/api/http";
import { csvRow, transactionExportColumns } from "@/lib/api/csv";
import { getTransactionsService } from "@/lib/services/transactions.service";
import type { TransactionRow } from "@/types/analytics";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const encoder = new TextEncoder();
const batchSize = 100;

function exportFilename(now = new Date()): string {
  return `maven-roasters-transactions-${now.toISOString().slice(0, 10).replaceAll("-", "")}.csv`;
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.has("page") || params.has("pageSize")) {
      throw new ApiRequestError(400, "VALIDATION_ERROR", "Export includes all matching filtered records; page and pageSize are not supported.");
    }
    const { filters, transactions } = parseApiQuery(request, true);
    const firstPage = await getTransactionsService({
      filters,
      page: 1,
      pageSize: batchSize,
      search: transactions.search,
      sortBy: transactions.sortBy,
      sortDirection: transactions.sortDirection,
    });
    let cancelled = false;
    let currentPage = 1;
    let currentItems: TransactionRow[] = firstPage.items;
    let itemIndex = 0;
    let headerSent = false;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (cancelled) return;
        try {
          if (!headerSent) {
            controller.enqueue(encoder.encode(csvRow(transactionExportColumns.map(([name]) => name))));
            headerSent = true;
            return;
          }
          if (itemIndex >= currentItems.length && currentPage < firstPage.totalPages) {
            currentPage += 1;
            const next = await getTransactionsService({
              filters,
              page: currentPage,
              pageSize: batchSize,
              search: transactions.search,
              sortBy: transactions.sortBy,
              sortDirection: transactions.sortDirection,
            });
            currentItems = next.items;
            itemIndex = 0;
          }
          if (itemIndex < currentItems.length) {
            const row = currentItems[itemIndex++];
            controller.enqueue(encoder.encode(csvRow(transactionExportColumns.map(([, key]) => row[key]))));
            return;
          }
          controller.close();
        } catch {
          controller.error(new Error("Transaction export failed."));
        }
      },
      cancel() { cancelled = true; },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${exportFilename()}"`,
        "Cache-Control": "no-store",
        "X-Export-Scope": "all-matching-filters",
        "X-Export-Record-Count": firstPage.totalItems,
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
