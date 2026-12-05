import { Suspense, type ReactNode } from "react";
import { DashboardShell, DashboardShellFallback } from "@/components/shell/dashboard-shell";
import { QueryProvider } from "@/components/providers/query-provider";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<DashboardShellFallback><p>Loading dashboard workspace…</p></DashboardShellFallback>}>
      <QueryProvider><DashboardShell>{children}</DashboardShell></QueryProvider>
    </Suspense>
  );
}
