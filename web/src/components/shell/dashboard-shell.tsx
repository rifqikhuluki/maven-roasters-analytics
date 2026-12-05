"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Activity,
  BarChart3,
  Coffee,
  Menu,
  PackageSearch,
  PanelLeftClose,
  PanelLeftOpen,
  ShoppingBag,
  Store,
  X,
  RefreshCw,
} from "lucide-react";
import { MavenMark } from "@/components/brand/maven-mark";
import { dashboardHref } from "@/lib/frontend/filters";
import { invalidateDashboardQueries } from "@/lib/frontend/query-keys";
import { GlobalFilterBar } from "./global-filter-bar";
import styles from "./dashboard-shell.module.css";

const destinations = [
  { label: "Overview", href: "/dashboard", icon: BarChart3 },
  { label: "Sales Analytics", href: "/dashboard/sales", icon: Activity },
  { label: "Product Analytics", href: "/dashboard/products", icon: PackageSearch },
  { label: "Store Analytics", href: "/dashboard/stores", icon: Store },
  { label: "Operational Analytics", href: "/dashboard/operations", icon: Coffee },
  { label: "Transaction Explorer", href: "/dashboard/transactions", icon: ShoppingBag },
];

function titleForPath(pathname: string) {
  return destinations.find((destination) => destination.href === pathname)?.label ?? "Overview";
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentSearch = searchParams.toString();
  const queryClient = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const pageTitle = titleForPath(pathname);

  useEffect(() => {
    setMobileOpen(false);
    if (window.matchMedia("(max-width: 767px)").matches) {
      menuButtonRef.current?.focus();
    }
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;

    sidebarRef.current?.querySelector<HTMLAnchorElement>("a[href]")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  return (
    <div className={`${styles.shell} ${collapsed ? styles.shellCollapsed : ""}`}>
      <a className={styles.skipLink} href="#main-content">Skip to content</a>
      {mobileOpen ? <button className={styles.scrim} type="button" aria-label="Close navigation" onClick={() => setMobileOpen(false)} /> : null}

      <aside
        id="dashboard-sidebar"
        ref={sidebarRef}
        className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ""} ${mobileOpen ? styles.sidebarMobileOpen : ""}`}
        aria-label="Primary navigation"
      >
        <div className={styles.brandRow}>
          <Link className={styles.brandLink} href={dashboardHref("/dashboard", currentSearch)}>
            <MavenMark size={34} />
            {!collapsed ? <span className={styles.wordmark}><strong>maven.</strong><small>ROASTERS ANALYTICS</small></span> : <span className={styles.srOnly}>Maven Roasters Analytics</span>}
          </Link>
          <button
            className={`${styles.iconButton} ${styles.sidebarToggle}`}
            type="button"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls="dashboard-sidebar"
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
          </button>
        </div>

        <p className={styles.navCaption}>{collapsed ? <span className={styles.srOnly}>Workspace</span> : "WORKSPACE"}</p>
        <nav className={styles.navigation} aria-label="Analytics modules">
          {destinations.map(({ label, href, icon: Icon }) => {
            const active = pathname === href || (href !== "/dashboard" && pathname.startsWith(`${href}/`));
            return (
              <Link
                key={href}
                className={`${styles.navLink} ${active ? styles.navLinkActive : ""}`}
                href={dashboardHref(href, currentSearch)}
                aria-current={active ? "page" : undefined}
                title={collapsed ? label : undefined}
                onClick={() => setMobileOpen(false)}
              >
                <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                {!collapsed ? <span>{label}</span> : <span className={styles.srOnly}>{label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className={styles.sidebarFoot}>
          <span className={styles.liveDot} aria-hidden="true" />
          {!collapsed ? <span><strong>Analytics workspace</strong><small>Read-only dashboard</small></span> : null}
        </div>
      </aside>

      <div className={styles.workspace}>
        <div className={styles.headerSection}>
        <header className={styles.header}>
          <button
            ref={menuButtonRef}
            className={`${styles.iconButton} ${styles.mobileMenu}`}
            type="button"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            aria-controls="dashboard-sidebar"
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? <X size={19} /> : <Menu size={19} />}
          </button>
          <div className={styles.headerContext}>
            <h1>{pageTitle}</h1>
          </div>
          <div className={styles.headerActions}>
            {pathname === "/dashboard" || pathname === "/dashboard/sales" || pathname === "/dashboard/stores" || pathname === "/dashboard/operations" || pathname === "/dashboard/transactions" ? <button className={styles.refreshButton} type="button" onClick={() => void invalidateDashboardQueries(queryClient)}><RefreshCw size={15} aria-hidden="true" /><span>Refresh</span></button> : null}
            <span className={styles.readOnlyBadge}><span className={styles.liveDot} />Read-only analytics</span>
          </div>
        </header>

        <GlobalFilterBar currentSearch={currentSearch} />
        </div>
        <main className={styles.main} id="main-content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

export function DashboardShellFallback({ children }: { children: ReactNode }) {
  return (
    <div className={styles.fallbackShell}>
      <aside className={styles.fallbackSidebar} aria-hidden="true"><MavenMark size={34} /></aside>
      <div className={styles.fallbackMain}>
        <header className={styles.fallbackHeader}><MavenMark size={28} /><span>Loading workspace</span></header>
        <main className={styles.main}>{children}</main>
      </div>
    </div>
  );
}
