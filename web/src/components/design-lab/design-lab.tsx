"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  ChevronLeft,
  CircleHelp,
  Coffee,
  Menu,
  PackageSearch,
  ShoppingBag,
  Store,
  X,
} from "lucide-react";
import {
  BrandingSection,
  ColorsSection,
  TypographySection,
  LayoutSection,
  PrimitiveSection,
  KpiSection,
  ChartShowcase,
  FilterSection,
  DataTableSection,
  SystemStatesSection,
} from "./showcases";
import { SectionHeading } from "./section-heading";
import { MavenMark } from "@/components/brand/maven-mark";
import styles from "./design-lab.module.css";

const destinations = [
  { label: "Overview", icon: BarChart3 },
  { label: "Sales Analytics", icon: Activity },
  { label: "Product Analytics", icon: PackageSearch },
  { label: "Store Analytics", icon: Store },
  { label: "Operational Analytics", icon: Coffee },
  { label: "Transaction Explorer", icon: ShoppingBag },
];

function SidebarContent({
  collapsed,
  active,
  onSelect,
}: {
  collapsed: boolean;
  active: string;
  onSelect: (label: string) => void;
}) {
  return (
    <>
      <a className={styles.brand} href="#lab-top" aria-label="Maven Roasters Design Lab">
        <span className={styles.brandBadge}><MavenMark size={30} /></span>
        {!collapsed && <span className={styles.brandText}><strong>maven.</strong><small>ROASTERS ANALYTICS</small></span>}
      </a>
      <div className={styles.navLabel}>{!collapsed && "WORKSPACE · DEMO"}</div>
      <nav className={styles.destinationNav} aria-label="Demonstration destinations">
        {destinations.map(({ label, icon: Icon }) => (
          <button
            key={label}
            type="button"
            className={`${styles.navItem} ${active === label ? styles.navItemActive : ""}`}
            aria-current={active === label ? "page" : undefined}
            title={collapsed ? label : undefined}
            onClick={() => onSelect(label)}
          >
            <Icon size={18} aria-hidden="true" />
            {!collapsed && <span>{label}</span>}
            {collapsed && <span className={styles.srOnly}>{label}</span>}
          </button>
        ))}
      </nav>
      <div className={styles.sidebarSpacer} />
      {!collapsed && (
        <div className={styles.datasetNote}>
          <span className={styles.demoDot} />
          <div><strong>Design Lab fixtures</strong><small>Synthetic · not connected</small></div>
        </div>
      )}
      <a className={styles.helpLink} href="#states" title="Jump to system state examples">
        <CircleHelp size={17} aria-hidden="true" />
        {!collapsed && <span>About this lab</span>}
      </a>
    </>
  );
}

export function DesignLab() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [active, setActive] = useState("Overview");
  const [notice, setNotice] = useState("");
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!mobileOpen) return;
    drawerRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  function chooseDestination(label: string) {
    const selectedFromMobile = mobileOpen;
    setActive(label);
    setMobileOpen(false);
    setNotice(`${label} selected in the shell demonstration. No production route was opened.`);
    if (selectedFromMobile) menuButtonRef.current?.focus();
  }

  return (
    <div className={`${styles.labShell} ${collapsed ? styles.labShellCollapsed : ""}`} id="lab-top">
      {mobileOpen && <button className={styles.scrim} aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
      <aside
        ref={drawerRef}
        className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ""} ${mobileOpen ? styles.sidebarMobileOpen : ""}`}
        aria-label="Design Lab navigation demonstration"
      >
        <SidebarContent collapsed={collapsed} active={active} onSelect={chooseDestination} />
      </aside>

      <div className={styles.workspace}>
        <header className={styles.header}>
          <button
            ref={menuButtonRef}
            type="button"
            className={`${styles.iconButton} ${styles.mobileMenu}`}
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? <X size={19} /> : <Menu size={19} />}
          </button>
          <div className={styles.breadcrumb}><span>Design Lab</span><span aria-hidden="true">/</span><strong>Component inventory</strong></div>
          <div className={styles.headerActions}>
            <span className={styles.fixtureBadge}><span className={styles.demoDot} />Synthetic demo data</span>
            <button
              type="button"
              className={`${styles.iconButton} ${styles.desktopCollapse}`}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            ><ChevronLeft size={18} className={collapsed ? styles.chevronFlipped : ""} /></button>
          </div>
        </header>

        <main className={styles.main} id="main-content">
          <section className={styles.pageIntro}>
            <div>
              <p className={styles.eyebrow}>UI-01 · SYSTEM EXPLORATION</p>
              <h1>Maven Roasters Analytics</h1>
              <p className={styles.introText}>A practical preview of the visual system, navigation, data displays, and interaction states.</p>
            </div>
            <div className={styles.introMeta}><span className={styles.statusDot} /> Development preview <span className={styles.metaDivider}>·</span> Read-only analytics</div>
          </section>

          {notice && <p className={styles.srOnly} role="status">{notice}</p>}

          <div className={styles.callout}>
            <div className={styles.calloutIcon}><Activity size={17} /></div>
            <p><strong>Design preview only.</strong> All values and transactions below are synthetic fixtures. This lab does not connect to the production API or database.</p>
          </div>

          <BrandingSection />
          <ColorsSection />
          <TypographySection />
          <LayoutSection />
          <PrimitiveSection />
          <section className={styles.section} id="navigation">
            <SectionHeading number="06" title="Collapsible sidebar & contextual header" description="Try collapsing the primary navigation on desktop or open its accessible drawer on a narrow screen. The module selector changes only demo shell state." />
            <div className={styles.demoFrame}>
              <div className={styles.demoFrameHeader}><span className={styles.demoDot} /> Live shell specimen</div>
              <div className={styles.shellSpecimen}>
                <div className={styles.shellMiniSidebar}>
                  <span className={styles.brandBadge}><Coffee size={15} /></span>
                  {destinations.slice(0, 4).map(({ label, icon: Icon }, index) => <span className={`${styles.miniNavIcon} ${index === 0 ? styles.miniNavActive : ""}`} title={label} key={label}><Icon size={15} /></span>)}
                </div>
                <div className={styles.shellMiniContent}>
                  <div className={styles.shellMiniHeader}><span>{active} <small>/ Current view</small></span><span className={styles.miniHeaderAction}>Date range <span aria-hidden="true">⌄</span></span></div>
                  <div className={styles.shellMiniBody}><div><strong>Context first</strong><p>One destination list; page context and applicable actions stay in the header.</p></div><div className={styles.miniChart}><i /><i /><i /><i /><i /></div></div>
                </div>
              </div>
              <p className={styles.demoCaption}>Desktop baseline: 248 px expanded · 72 px collapsed · 64 px contextual header.</p>
            </div>
          </section>
          <KpiSection />
          <ChartShowcase />
          <FilterSection />
          <DataTableSection />
          <SystemStatesSection />

          <footer className={styles.footer}>Maven Roasters Analytics · UI-01 Design Lab · Local development only</footer>
        </main>
      </div>
    </div>
  );
}
