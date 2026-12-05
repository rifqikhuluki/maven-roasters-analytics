"use client";

import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { shouldRetryApiRequest } from "@/lib/frontend/api-client";

export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        retry: (failureCount, error) => shouldRetryApiRequest(failureCount, error),
      },
    },
  }));

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
