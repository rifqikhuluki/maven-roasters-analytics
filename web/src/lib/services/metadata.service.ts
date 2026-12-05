import "server-only";

import { createAnalyticsContext } from "@/lib/services/shared";

export async function getMetadataService(input: unknown = {}) {
  const { metadata } = await createAnalyticsContext(input);
  return metadata;
}
