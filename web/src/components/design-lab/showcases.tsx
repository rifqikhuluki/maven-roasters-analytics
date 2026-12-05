"use client";

import { useMemo, useState } from "react";
import {
  ArrowDownRight, ArrowUpRight, CalendarDays, Check, ChevronDown,
  ChevronLeft, ChevronRight, Download, Eye, Filter, MoreHorizontal,
  RefreshCw, Search, SlidersHorizontal, X,
} from "lucide-react";
import { EChart } from "@/components/charts/echart";
import { MavenMark } from "@/components/brand/maven-mark";
import { chartRecipes } from "./chart-options";
import { SectionHeading } from "./section-heading";
import styles from "./design-lab.module.css";

const colors = [
  ["Brand primary", "--brand-primary", "#F47748"], ["Brand secondary", "--brand-secondary", "#FFAA78"],
  ["Selected surface", "--brand-soft", "#FFF0E8"], ["Brand ink", "--brand-ink", "#A54A29"],
  ["Canvas", "--background", "#F5F5F3"], ["Surface", "--card", "#FFFFFF"],
  ["Warm Espresso", "--surface-dark", "#3F342D"], ["Espresso hover", "--surface-dark-hover", "#342B25"],
  ["On dark surface", "--featured-foreground", "#FFF9F4"], ["Muted on dark", "--featured-muted", "#E6D8CC"],
  ["Foreground", "--foreground", "#252621"], ["Secondary text", "--muted-foreground", "#62665D"],
  ["Muted", "--muted-decorative", "#8B8D85"], ["Border", "--border", "#E3E5DF"],
  ["Positive", "--success", "#26794F"], ["Negative", "--danger", "#B33E35"],
];

function BrandMark({ variant, size = 30 }: { variant: "monogram" | "bean" | "signal"; size?: number }) {
  if (variant === "monogram") return <MavenMark size={size} />;
  if (variant === "bean") return <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className={styles.brandConceptSvg}><path d="M22.9 4.7c-5.5-2.3-13.4 2.1-17 9.8-3.7 7.8-1.8 15.1 3.7 13.8 6.3-1.4 12.4-6.5 15.4-13 2.4-5.2 1.6-9.2-2.1-10.6Z" /><path d="M8.4 25.2c4.7-6.2 8.9-11.1 15.9-17" /></svg>;
  return <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className={styles.brandConceptSvg}><path d="M5 25V13m7 12V8m7 17V16m7 9V5" /><path d="M3 27h26" /></svg>;
}

export function BrandingSection() {
  const concepts = [
    { variant: "monogram" as const, title: "A · Minimal m. — approved", note: "Owner-approved compact typographic mark for the Maven identity." },
    { variant: "bean" as const, title: "B · Abstract coffee form", note: "A quiet bean-like gesture without a literal cafe illustration." },
    { variant: "signal" as const, title: "C · Analytics geometry", note: "Rising bars suggest measurement without implying growth." },
  ];
  return <section className={styles.section} id="branding">
    <SectionHeading number="01" title="Branding & visual identity" description="Option A is the approved direction. Options B and C remain unselected explorations." />
    <div className={styles.brandGrid}>{concepts.map((concept) => <article className={styles.brandCard} key={concept.variant}>
      <div className={styles.brandLockup}><span className={styles.brandBadge}><BrandMark variant={concept.variant} size={22} /></span><span><strong>maven.</strong><small>ROASTERS ANALYTICS</small></span></div>
      <div className={styles.brandSizes}><span className={styles.brandBadge}><BrandMark variant={concept.variant} size={24} /></span><span className={styles.brandBadgeLarge}><BrandMark variant={concept.variant} size={38} /></span><span className={styles.faviconSpec}><BrandMark variant={concept.variant} size={20} /></span><small>24 px · 40 px · favicon</small></div>
      <h3>{concept.title}</h3><p>{concept.note}</p>
    </article>)}</div>
    <p className={styles.reviewNote}>Minimal m. is approved by the project owner. The warm orange and Warm Espresso direction follows the approved project palette.</p>
  </section>;
}

export function ColorsSection() {
  return <section className={styles.section} id="tokens">
    <SectionHeading number="02" title="Color & semantic tokens" description="One token source for interface surfaces, status, and chart roles. Orange is an accent; it is not a substitute for readable contrast." />
    <div className={styles.tokenGrid}>{colors.map(([label, token, value]) => <article className={styles.tokenCard} key={token}>
      <span className={styles.tokenSwatch} style={{ backgroundColor: value }} /><span className={styles.tokenLabel}>{label}</span><code>{value}</code>
    </article>)}</div>
    <div className={styles.semanticRow}><span><i className={styles.positiveDot} />Positive trend</span><span><i className={styles.negativeDot} />Negative trend</span><span><i className={styles.neutralDot} />Missing / unavailable</span><small>Meaning is not conveyed by color alone.</small></div>
  </section>;
}

export function TypographySection() {
  return <section className={styles.section} id="typography">
    <SectionHeading number="03" title="Geist typography" description="Geist Sans provides the interface voice; Geist Mono is reserved for technical identifiers. Numeric values use tabular alignment." />
    <div className={styles.typeGrid}>
      <article className={styles.panel}><p className={styles.eyebrow}>PAGE TITLE · 32 / 40 · 600</p><h3 className={styles.typeTitle}>Clear decisions start with clear data.</h3><p className={styles.typeBody}>A focused analytical workspace for everyday coffee shop operations.</p></article>
      <article className={styles.panel + " " + styles.typeMetrics}><p className={styles.eyebrow}>TABULAR METRICS</p><strong>USD 12,480.50</strong><span>1,248 transactions · 2.45 units / transaction</span><code>transaction_id · 000000042731</code></article>
      <article className={styles.typeSpecimen}><span>Geist Sans</span><span className={styles.specimenMono}>Geist Mono · TRX-2024-017</span><p>Regular · Medium · Semibold</p></article>
    </div>
  </section>;
}

export function LayoutSection() {
  return <section className={styles.section} id="layout">
    <SectionHeading number="04" title="Spacing & layout" description="A 4 px rhythm, measured page gutters, and a fluid grid. Card density follows content priority rather than decorative variety." />
    <div className={styles.layoutGrid}>
      <article className={styles.panel}><p className={styles.eyebrow}>SPACING SCALE · 4 PX BASE</p><div className={styles.spacingList}>{[4, 8, 12, 16, 20, 24, 32, 40, 48].map((value) => <div className={styles.spacingItem} key={value}><span>{value}px</span><i style={{ width: value * 2 }} /></div>)}</div></article>
      <article className={styles.panel}><p className={styles.eyebrow}>12-COLUMN CONTENT GRID</p><div className={styles.layoutPreview}>{Array.from({ length: 12 }, (_, index) => <i key={index} />)}</div><div className={styles.layoutCaption}><span>Canvas padding 24–32</span><span>Card gap 16–24</span><span>Card radius 16</span></div></article>
    </div>
  </section>;
}

export function PrimitiveSection() {
  const [segment, setSegment] = useState("Revenue");
  const [checked, setChecked] = useState(true);
  const [feedback, setFeedback] = useState("");
  return <section className={styles.section} id="primitives">
    <SectionHeading number="05" title="UI primitives" description="Reusable controls with visible focus, selected, disabled, and validation states. Interactions here affect only the demonstration." />
    <div className={styles.primitiveGrid}>
      <article className={styles.panel}><p className={styles.eyebrow}>BUTTONS & BADGES</p><div className={styles.controlRow}><button className={styles.primaryButton} onClick={() => setFeedback("Primary action selected in preview.")}>Primary action</button><button className={styles.secondaryButton} onClick={() => setFeedback("Secondary action selected in preview.")}>Secondary</button><button className={styles.iconButton} aria-label="More specimen actions" title="More actions"><MoreHorizontal size={18} /></button></div><div className={styles.controlRow}><span className={styles.badgeSuccess}>Available</span><span className={styles.badgeNeutral}>Historical</span><span className={styles.badgeWarning}>Review</span></div><p className={styles.controlFeedback} role="status">{feedback}</p></article>
      <article className={styles.panel}><p className={styles.eyebrow}>INPUTS & SELECT</p><label className={styles.fieldLabel}>Search products<input className={styles.textInput} placeholder="Type a sample name" aria-label="Search products specimen" /></label><label className={styles.fieldLabel}>Time period<select className={styles.selectInput} defaultValue="Morning"><option>Morning</option><option>Afternoon</option><option>Evening</option><option>Other</option></select></label><button className={styles.checkboxControl} aria-pressed={checked} onClick={() => setChecked((value) => !value)}><span className={checked ? styles.checkboxChecked : styles.checkbox}>{checked && <Check size={13} />}</span>Include weekends</button></article>
      <article className={styles.panel}><p className={styles.eyebrow}>SEGMENTED CONTROL & TOOLTIP</p><div className={styles.segmented} role="group" aria-label="Metric specimen">{["Revenue", "Quantity", "Transactions"].map((item) => <button key={item} className={segment === item ? styles.segmentActive : ""} aria-pressed={segment === item} onClick={() => setSegment(item)}>{item}</button>)}</div><span className={styles.tooltipExample} tabIndex={0} title="A tooltip provides context without hiding the control.">Hover or focus for context <span aria-hidden="true">ⓘ</span></span><p className={styles.controlFeedback} role="status">Selected: {segment}</p></article>
    </div>
  </section>;
}

export function KpiSection() {
  return <section className={styles.section} id="metrics">
    <SectionHeading number="07" title="KPI & analytical components" description="Synthetic examples show hierarchy, unit labeling, and the difference between a metric and its comparison context." />
    <div className={styles.kpiGrid}>
      <article className={styles.kpiCard + " " + styles.kpiFeatured}><div className={styles.kpiTop}><span>Sample revenue</span><span className={styles.kpiMark}>USD</span></div><strong>$12,480.50</strong><div className={styles.growthPositive}><ArrowUpRight size={15} />+4.8% <span>vs. sample period</span></div><p>Illustrative value · synthetic fixture</p></article>
      <article className={styles.kpiCard}><div className={styles.kpiTop}><span>Transactions</span><span className={styles.kpiIcon}><RefreshCw size={15} /></span></div><strong>2,661</strong><div className={styles.growthNegative}><ArrowDownRight size={15} />−1.2% <span>vs. sample period</span></div><p>Recorded sample events</p></article>
      <article className={styles.kpiCard}><div className={styles.kpiTop}><span>Average transaction value</span><span className={styles.kpiIcon}>AVG</span></div><strong>$4.69</strong><div className={styles.neutralMetric}>N/A <span>comparison unavailable</span></div><p>Null is not displayed as zero</p></article>
    </div>
    <div className={styles.supportGrid}>
      <article className={styles.panel}><p className={styles.eyebrow}>RANKING ITEM · SAMPLE</p><div className={styles.rankRow}><span className={styles.rankNumber}>01</span><div className={styles.rankName}><strong>Maple oat latte</strong><small>Sample product · category label</small></div><strong className={styles.rankValue}>$1,840.00</strong></div><div className={styles.rankTrack}><i style={{ width: "72%" }} /></div></article>
      <article className={styles.insightCard}><span className={styles.insightIcon}><Eye size={17} /></span><div><p className={styles.eyebrow}>DESCRIPTIVE INSIGHT · FIXTURE</p><h3>Sample category mix shifted in this demonstration.</h3><p>Illustrative evidence only; no causal or production claim.</p></div></article>
    </div>
  </section>;
}

export function ChartShowcase() {
  return <section className={styles.section} id="charts">
    <SectionHeading number="08" title="Apache ECharts showcase" description="Thirteen native ECharts recipes use synthetic fixtures, a shared restrained theme, and a responsive container lifecycle. Values below are not Maven historical results." />
    <div className={styles.chartGrid}>{chartRecipes.map((chart) => <article className={styles.chartCard} key={chart.title}>
      <div className={styles.chartCardHeader}><div><span className={styles.recipeTag}>{chart.recipe}</span><h3>{chart.title}</h3></div><button className={styles.chartMore} type="button" aria-label={"More information about " + chart.title} title={chart.description}><MoreHorizontal size={18} /></button></div>
      <p className={styles.chartDescription}>{chart.description}</p><EChart option={chart.option} label={chart.label} className={chart.title.includes("heatmap") ? styles.heatmap : styles.chart} /><p className={styles.chartFootnote}>Synthetic demonstration · illustrative units</p>
    </article>)}</div>
  </section>;
}

export function FilterSection() {
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [store, setStore] = useState("Sample store A");
  const [category, setCategory] = useState("Coffee");
  const [categories, setCategories] = useState(["Coffee", "Tea"]);
  const [notice, setNotice] = useState("");
  return <section className={styles.section} id="filters">
    <SectionHeading number="09" title="Filter controls" description="A compact filter workspace with explicit date boundaries and clearable selections. Options are fixtures, not live metadata." />
    <article className={styles.panel}>
      <div className={styles.filterToolbar}><div className={styles.filterLead}><span className={styles.filterIcon}><Filter size={17} /></span><div><strong>Explore sample activity</strong><small>Demo coverage: 2024-01-01 — 2024-03-31</small></div></div><div className={styles.filterActions}><button className={styles.secondaryButton} onClick={() => setNotice("Refresh is a visual specimen; no request was sent.")}><RefreshCw size={15} />Refresh</button><button className={styles.secondaryButton} onClick={() => setFiltersOpen((open) => !open)} aria-expanded={filtersOpen}><SlidersHorizontal size={15} />Filters <ChevronDown size={14} /></button></div></div>
      {filtersOpen && <div className={styles.filtersGrid}>
        <label className={styles.fieldLabel}>Start date<span className={styles.dateInput}><CalendarDays size={15} /><input type="date" defaultValue="2024-01-01" /></span></label>
        <label className={styles.fieldLabel}>End date<span className={styles.dateInput}><CalendarDays size={15} /><input type="date" defaultValue="2024-03-31" /></span></label>
        <label className={styles.fieldLabel}>Store<select className={styles.selectInput} value={store} onChange={(event) => setStore(event.target.value)}><option>Sample store A</option><option>Sample store B</option><option>Sample store C</option></select></label>
        <label className={styles.fieldLabel}>Category<select className={styles.selectInput} value={category} onChange={(event) => setCategory(event.target.value)}><option>Coffee</option><option>Tea</option><option>Bakery</option></select></label>
        <label className={styles.fieldLabel}>Time period<select className={styles.selectInput} defaultValue="All periods"><option>All periods</option><option>Morning</option><option>Afternoon</option><option>Evening</option><option>Other</option></select></label>
        <label className={styles.fieldLabel}>Day type<select className={styles.selectInput} defaultValue="All days"><option>All days</option><option>Weekday</option><option>Weekend</option></select></label>
      </div>}
      <div className={styles.appliedFilters}><span className={styles.appliedLabel}>Applied demo filters</span><span className={styles.filterChip}>{store}<button aria-label={"Remove " + store} onClick={() => setStore("All sample stores")}><X size={12} /></button></span><span className={styles.filterChip}>{category}<button aria-label={"Remove " + category} onClick={() => setCategory("All categories")}><X size={12} /></button></span><details className={styles.multiSelect}><summary>Categories ({categories.length})</summary><div className={styles.multiSelectPopover}>{["Coffee", "Tea", "Bakery"].map((item) => <label key={item}><input type="checkbox" checked={categories.includes(item)} onChange={() => setCategories((current) => current.includes(item) ? current.filter((value) => value !== item) : [...current, item])} />{item}</label>)}</div></details><button className={styles.textButton} onClick={() => { setStore("All sample stores"); setCategory("All categories"); setCategories([]); setNotice("Sample filters reset."); }}>Reset</button><button className={styles.applyButton} onClick={() => setNotice("Sample filter choices applied to the presentation state only.")}>Apply filters</button></div>
      {notice && <p className={styles.controlFeedback} role="status">{notice}</p>}
    </article>
  </section>;
}

type DemoTransaction = { id: string; date: string; time: string; product: string; quantity: number; price: string; revenue: string; store: string };
const demoRows: DemoTransaction[] = [
  { id: "DEMO-TRX-1041", date: "2024-03-11", time: "08:42:18", product: "House blend · small", quantity: 2, price: "4.25", revenue: "8.50", store: "Sample store A" },
  { id: "DEMO-TRX-1042", date: "2024-03-11", time: "09:15:06", product: "Maple oat latte", quantity: 1, price: "5.75", revenue: "5.75", store: "Sample store B" },
  { id: "DEMO-TRX-1043", date: "2024-03-10", time: "14:06:32", product: "Citrus cold brew", quantity: 2, price: "5.20", revenue: "10.40", store: "Sample store A" },
  { id: "DEMO-TRX-1044", date: "2024-03-09", time: "18:24:10", product: "Oat cookie", quantity: 3, price: "2.10", revenue: "6.30", store: "Sample store C" },
  { id: "DEMO-TRX-1045", date: "2024-03-08", time: "10:32:54", product: "House blend · large", quantity: 1, price: "4.90", revenue: "4.90", store: "Sample store B" },
  { id: "DEMO-TRX-1046", date: "2024-03-07", time: "12:44:21", product: "Maple oat latte", quantity: 2, price: "5.75", revenue: "11.50", store: "Sample store A" },
];

export function DataTableSection() {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"date" | "revenue">("date");
  const [page, setPage] = useState(0);
  const [showStore, setShowStore] = useState(true);
  const [selected, setSelected] = useState<DemoTransaction | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...demoRows].filter((row) => !needle || (row.id + " " + row.product + " " + row.store).toLowerCase().includes(needle)).sort((a, b) => sort === "date" ? b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || b.id.localeCompare(a.id) : Number(b.revenue) - Number(a.revenue));
  }, [query, sort]);
  const pageSize = 3;
  const visibleRows = filtered.slice(page * pageSize, (page + 1) * pageSize);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));

  return <section className={styles.section} id="transactions">
    <SectionHeading number="10" title="Transaction table & detail" description="A read-only workspace specimen with local search, sorting, pagination, optional column visibility, and a non-editable detail drawer." />
    <article className={styles.tableCard}>
      <div className={styles.tableToolbar}><div><strong>Sample transactions</strong><small>{filtered.length} matching fixture rows</small></div><div className={styles.tableTools}>
        <label className={styles.searchInput}><Search size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Search ID or product" aria-label="Search synthetic transactions" /></label>
        <label className={styles.columnToggle}><input type="checkbox" checked={showStore} onChange={(event) => setShowStore(event.target.checked)} />Store</label>
        <button className={styles.secondaryButton} onClick={() => setExportMessage("Presentation only — no CSV file was generated.")}><Download size={15} />Export concept</button>
      </div></div>
      <div className={styles.tableWrap}><table className={styles.dataTable}><thead><tr><th>Transaction ID</th><th>Date & time</th><th>Product</th><th className={styles.numberCell}><button className={styles.sortButton} onClick={() => setSort("revenue")}>Revenue {sort === "revenue" ? "↓" : ""}</button></th>{showStore && <th>Store</th>}<th aria-label="Open details" /></tr></thead><tbody>{visibleRows.map((row) => <tr key={row.id}>
        <td><code>{row.id}</code></td><td><span>{row.date}</span><small>{row.time}</small></td><td>{row.product}<small>Qty {row.quantity} · unit USD {row.price}</small></td><td className={styles.numberCell}>USD {row.revenue}</td>{showStore && <td>{row.store}</td>}<td><button className={styles.rowAction} aria-label={"View details for " + row.id} onClick={() => setSelected(row)}><Eye size={15} /></button></td>
      </tr>)}</tbody></table>{visibleRows.length === 0 && <div className={styles.tableEmpty}>No synthetic rows match this search.</div>}</div>
      <div className={styles.tableFooter}><span>Fixture preview · not connected to production</span><div className={styles.pagination}><button className={styles.iconButton} aria-label="Previous page" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}><ChevronLeft size={16} /></button><span>Page {page + 1} of {pageCount}</span><button className={styles.iconButton} aria-label="Next page" disabled={(page + 1) >= pageCount} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}><ChevronRight size={16} /></button></div></div>
      {exportMessage && <p className={styles.controlFeedback} role="status">{exportMessage}</p>}
    </article>
    {selected && <div className={styles.drawerBackdrop} role="presentation" onClick={() => setSelected(null)}><aside className={styles.detailDrawer} role="dialog" aria-modal="true" aria-labelledby="transaction-detail-title" onClick={(event) => event.stopPropagation()}>
      <div className={styles.drawerHeader}><div><p className={styles.eyebrow}>READ-ONLY DETAIL · FIXTURE</p><h3 id="transaction-detail-title">Transaction detail</h3></div><button className={styles.iconButton} aria-label="Close transaction detail" onClick={() => setSelected(null)}><X size={18} /></button></div>
      <dl className={styles.detailList}>{[["Transaction ID", selected.id], ["Date", selected.date], ["Time", selected.time], ["Product", selected.product], ["Quantity", String(selected.quantity)], ["Unit price", "USD " + selected.price], ["Revenue", "USD " + selected.revenue], ["Store", selected.store]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><p className={styles.detailHint}>This specimen has no edit or delete actions.</p>
    </aside></div>}
  </section>;
}

export function SystemStatesSection() {
  const [state, setState] = useState<"ready" | "loading" | "empty" | "error">("ready");
  return <section className={styles.section} id="states">
    <SectionHeading number="11" title="Loading, empty, error & system states" description="The same content area handles initial loading, valid zero matches, and an unavailable source without leaking infrastructure details." />
    <div className={styles.stateControls} role="group" aria-label="Choose demonstration state">{(["ready", "loading", "empty", "error"] as const).map((item) => <button key={item} className={state === item ? styles.segmentActive : ""} aria-pressed={state === item} onClick={() => setState(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</div>
    <div className={styles.statePanel} aria-live="polite">
      {state === "loading" && <div className={styles.skeletonState}><span /><span /><span /><span /></div>}
      {state === "empty" && <div className={styles.stateMessage}><span className={styles.stateIcon}><Search size={19} /></span><h3>No matching sample activity</h3><p>Try a broader date range or reset the demonstration filters.</p><button className={styles.secondaryButton} onClick={() => setState("ready")}>Reset preview</button></div>}
      {state === "error" && <div className={styles.stateMessage}><span className={styles.stateIconError}><RefreshCw size={19} /></span><h3>Sample data is unavailable</h3><p>This is a controlled UI state. No database request was attempted.</p><button className={styles.secondaryButton} onClick={() => setState("ready")}><RefreshCw size={14} />Retry preview</button></div>}
      {state === "ready" && <div className={styles.readyState}><span className={styles.statusDot} /><div><strong>Preview content is ready</strong><p>Fixture state only · not a connectivity indicator</p></div><span className={styles.badgeNeutral}>Synthetic</span></div>}
    </div>
    <p className={styles.reducedMotion}><span className={styles.motionMark} /> Motion respects <code>prefers-reduced-motion</code>.</p>
  </section>;
}
