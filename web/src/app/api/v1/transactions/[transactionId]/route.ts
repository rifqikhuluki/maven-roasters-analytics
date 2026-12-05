import { ApiRequestError, errorResponse, notFoundResponse, successResponse } from "@/lib/api/http";
import { getTransactionDetailService } from "@/lib/services/transactions.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const transactionIdPattern = /^[1-9]\d{0,18}$/;
const maxBigint = BigInt("9223372036854775807");

export async function GET(_request: Request, context: { params: Promise<{ transactionId: string }> }) {
  try {
    const { transactionId } = await context.params;
    if (!transactionIdPattern.test(transactionId) || BigInt(transactionId) > maxBigint) {
      throw new ApiRequestError(400, "INVALID_TRANSACTION_ID", "Transaction identifier must be a positive integer.");
    }
    const data = await getTransactionDetailService(transactionId);
    return data ? successResponse(data) : notFoundResponse();
  } catch (error) {
    return errorResponse(error);
  }
}
