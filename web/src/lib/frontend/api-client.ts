import { z, type ZodType } from "zod";

export class FrontendApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "FrontendApiError";
  }
}

const errorEnvelopeSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export async function fetchApiData<T>(
  path: string,
  schema: ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method: "GET",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new FrontendApiError("The analytics service returned an unreadable response.", response.status, "INVALID_RESPONSE");
  }

  if (!response.ok) {
    const parsedError = errorEnvelopeSchema.safeParse(body);
    throw new FrontendApiError(
      parsedError.success ? parsedError.data.error.message : "The analytics request could not be completed.",
      response.status,
      parsedError.success ? parsedError.data.error.code : "REQUEST_FAILED",
    );
  }

  const result = schema.safeParse(body);
  if (!result.success) {
    throw new FrontendApiError("The analytics response did not match the expected data contract.", response.status, "INVALID_RESPONSE");
  }

  return result.data;
}

export function shouldRetryApiRequest(failureCount: number, error: unknown) {
  if (failureCount >= 1) return false;
  if (error instanceof FrontendApiError) return error.status >= 500;
  return error instanceof TypeError;
}

export function getSafeApiErrorMessage(error: unknown) {
  if (error instanceof FrontendApiError) return error.message;
  return "Analytics data is temporarily unavailable.";
}
