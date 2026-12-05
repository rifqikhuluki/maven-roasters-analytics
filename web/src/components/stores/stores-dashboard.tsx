"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useSearchParams } from "next/navigation";
import { EChart } from "@/components/charts/echart";
import { categoryChartColor } from "@/components/charts/chart-palettes";
import { fetchApiData, getSafeApiErrorMessage, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, queryKeys } from "@/lib/frontend/query-keys";
import { storesResponseSchema, type StoreComparisonMetric, type StoresData } from "@/lib/frontend/stores-contract";
import styles from "./stores-dashboard.module.css";

const storeColorMap: Readonly<Record<string, string>> = {
  "hell's kitchen": "#F97316",
  astoria: "#729B87",
  "lower manhattan": "#C49A60",
};
const storeFallbackColors = ["#819BB5", "#9C7560", "#A28CB5", "#B5BC79", "#D58B87", "#9299A3", "#688C91", "#C88963", "#7D9270", "#A7838F", "#7397A1", "#B39B63", "#8D83A4"];
const comparisonMetrics: Array<{ value: StoreComparisonMetric; label: string }> = [
  { value: "revenue", label: "Revenue" },
  { value: "transactions", label: "Transactions" },
  { value: "quantity", label: "Units" },
  { value: "averageTransactionValue", label: "Avg transaction" },
];

function formatMoney(value: string | null) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ""] = unsigned.split(".");
  try {
    let cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") cents += 1n;
    return `${negative && cents > 0n ? "-" : ""}$${(cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(cents % 100n).toString().padStart(2, "0")}`;
  } catch { return "N/A"; }
}

function formatInteger(value: string | null) {
  if (value === null || !/^\d+$/.test(value)) return "N/A";
  try { return BigInt(value).toLocaleString("en-US"); } catch { return "N/A"; }
}

function formatPercent(value: string | null) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ""] = unsigned.split(".");
  try {
    let hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") hundredths += 1n;
    return `${negative && hundredths > 0n ? "-" : ""}${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
  } catch { return "N/A"; }
}

function chartCoordinate(value: string, kind: "money" | "integer" | "ratio"): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  if (kind === "money" && (parsed < 0 || !Number.isSafeInteger(Math.round(parsed * 100)))) return null;
  if (kind === "integer" && (parsed < 0 || !Number.isSafeInteger(parsed))) return null;
  if (kind === "ratio" && Math.abs(parsed) > 1_000_000) return null;
  return parsed;
}

function colorForStore(storeLocation: string) {
  const normalized = storeLocation.trim().toLocaleLowerCase("en-US");
  const mapped = storeColorMap[normalized];
  if (mapped) return mapped;
  let hash = 2166136261;
  for (const character of normalized) hash = Math.imul(hash ^ (character.codePointAt(0) ?? 0), 16777619) >>> 0;
  return storeFallbackColors[hash % storeFallbackColors.length];
}

function formatRatio(value: string | null) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  try {
    let hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") hundredths += 1n;
    return `${negative && hundredths > 0n ? "-" : ""}${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, "0")}`;
  } catch { return "N/A"; }
}

function formatMonthLabel(periodStart: string) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(periodStart);
  if (!match) return periodStart;
  const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
  return `${month} '${match[1].slice(2)}`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

function Panel({ title, description, className, action, children }: { title: string; description: string; className: string; action?: ReactNode; children: ReactNode }) {
  return <section className={`${styles.panel} ${className}`}><header className={styles.panelHeader}><div><h2>{title}</h2><p>{description}</p></div>{action}</header>{children}</section>;
}

function SummaryCard({ label, value, note }: { label: string; value: string; note: string }) {
  return <article className={styles.summaryCard}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>;
}

function StoreCards({ data }: { data: StoresData }) {
  if (!data.stores.length) return <div className={styles.state}>Tidak ada cabang yang sesuai dengan filter aktif.</div>;
  return <div className={styles.storeCards}>{data.stores.map((store) => <article key={store.storeId} className={styles.storeCard} style={{ "--store-color": colorForStore(store.storeLocation) } as CSSProperties}>
    <div className={styles.storeTitle}><strong>{store.storeLocation}</strong><span className={styles.rankBadge}>Revenue rank {store.revenueRank}</span></div>
    <strong className={styles.storeRevenue}>{formatMoney(store.revenue)}</strong>
    <div className={styles.storeMeta}><span>{formatInteger(store.transactions)} transactions</span><span>{formatInteger(store.quantity)} units</span><span>Avg transaction {formatMoney(store.averageTransactionValue)}</span></div>
  </article>)}</div>;
}

function StoreComparison({ data, metric }: { data: StoresData; metric: StoreComparisonMetric }) {
  if (!data.stores.length) return <div className={styles.state}>Perbandingan cabang belum tersedia untuk filter ini.</div>;
  const values = data.stores.map((store) => {
    if (metric === "revenue") return store.revenue;
    if (metric === "transactions") return store.transactions;
    if (metric === "quantity") return store.quantity;
    return store.averageTransactionValue;
  });
  const kind = metric === "transactions" || metric === "quantity" ? "integer" : "money";
  const coordinates = values.map((value) => value === null ? null : chartCoordinate(value, kind));
  if (coordinates.some((value, index) => values[index] !== null && value === null)) return <div className={styles.state}>Nilai cabang berada di luar rentang chart yang aman.</div>;
  const unit = metric === "revenue" || metric === "averageTransactionValue" ? "USD" : metric === "quantity" ? "Units" : "Transactions";
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 94, bottom: 24, left: 105, containLabel: true },
    tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" }, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? kind === "money" ? formatMoney(value.toFixed(2)) : formatInteger(String(Math.round(value))) : "N/A" },
    xAxis: { type: "value", min: 0, name: unit, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: data.stores.map((store) => store.storeLocation), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: "#62665D", width: 118, overflow: "truncate" } },
    series: [{ name: unit, type: "bar", data: coordinates.map((value, index) => ({ value, itemStyle: { color: colorForStore(data.stores[index].storeLocation), borderRadius: [0, 5, 5, 0] } })), barMaxWidth: 32, barMinHeight: 5, label: { show: true, position: "right", distance: 5, color: "#62665D", fontSize: 9, formatter: (item: unknown) => { if (typeof item !== "object" || item === null || !("value" in item) || typeof item.value !== "number") return "N/A"; return kind === "money" ? formatMoney(item.value.toFixed(2)) : formatInteger(String(Math.round(item.value))); } } }],
  };
  return <><EChart option={option} label={`Store comparison by ${unit.toLowerCase()}`} className={styles.chart} /><p className={styles.footnote}>Urutan cabang mengikuti peringkat revenue dari API. Pilihan metrik hanya mengganti nilai yang ditampilkan.</p></>;
}

function StoreShare({ data }: { data: StoresData }) {
  if (!data.stores.length || data.summary.transactions === "0") return <div className={styles.state}>Belum ada kontribusi revenue cabang pada filter ini.</div>;
  const values = data.stores.map((store) => chartCoordinate(store.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai revenue cabang berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    tooltip: { trigger: "item", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (params: unknown) => {
      if (typeof params !== "object" || params === null || !("dataIndex" in params) || typeof params.dataIndex !== "number") return "";
      const store = data.stores[params.dataIndex];
      return store ? `${escapeHtml(store.storeLocation)}<br/>Revenue: ${formatMoney(store.revenue)}<br/>Contribution: ${formatPercent(store.contributionPercent)}` : "";
    } },
    series: [{ type: "pie", radius: ["54%", "78%"], center: ["50%", "44%"], avoidLabelOverlap: true, label: { show: false }, itemStyle: { borderColor: "#FFFFFF", borderWidth: 3 }, data: data.stores.map((store) => ({ name: store.storeLocation, value: chartCoordinate(store.revenue, "money"), itemStyle: { color: colorForStore(store.storeLocation) } })) }],
  };
  return <div className={styles.chartAndLegend}><EChart option={option} label="Store revenue contribution donut" className={styles.donut} /><div className={styles.legend} aria-label="Store revenue contribution legend">{data.stores.map((store) => <div className={styles.legendRow} key={store.storeId}><i className={styles.swatch} style={{ backgroundColor: colorForStore(store.storeLocation) }} /><span title={store.storeLocation}>{store.storeLocation}</span></div>)}</div></div>;
}

function StoreSelector({ stores, selectedId, onSelect, label }: { stores: StoresData["stores"]; selectedId: string; onSelect: (value: string) => void; label: string }) {
  return <label className={styles.storeSelector}><span>{label}</span><select value={selectedId} onChange={(event) => onSelect(event.target.value)} aria-label={label}>{stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.storeLocation}</option>)}</select></label>;
}

function StoreRevenueTrend({ data, selectedId }: { data: StoresData; selectedId: string }) {
  if (!data.revenueTrend.length || data.stores.length === 0) return <div className={styles.state}>Belum ada tren revenue bulanan untuk filter ini.</div>;
  const store = data.stores.find((item) => item.storeId === selectedId) ?? data.stores.find((item) => item.revenueRank === 1) ?? data.stores[0];
  const rows = data.revenueTrend.filter((row) => row.storeId === store.storeId).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  if (!rows.length) return <div className={styles.trendContent}><div className={styles.state}>Belum ada data tren bulanan untuk cabang ini pada filter aktif.</div></div>;
  const values = rows.map((row) => chartCoordinate(row.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai revenue tren cabang berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 14, right: 20, bottom: 34, left: 66, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (params: unknown) => {
      const point = Array.isArray(params) ? params[0] as { dataIndex?: number } | undefined : undefined;
      const row = typeof point?.dataIndex === "number" ? rows[point.dataIndex] : undefined;
      return row ? `${escapeHtml(store.storeLocation)} · ${formatMonthLabel(row.periodStart)}<br/>Revenue: ${formatMoney(row.revenue)}` : "";
    } },
    xAxis: { type: "category", data: rows.map((row) => formatMonthLabel(row.periodStart)), axisTick: { show: false }, axisLabel: { color: "#62665D", hideOverlap: true } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: store.storeLocation, type: "line", data: values, showSymbol: rows.length <= 18, symbolSize: 6, smooth: false, lineStyle: { color: colorForStore(store.storeLocation), width: 2.5 }, itemStyle: { color: colorForStore(store.storeLocation) }, areaStyle: { color: `${colorForStore(store.storeLocation)}2B` } }],
  };
  return <div className={styles.trendContent}><EChart option={option} label={`Monthly revenue trend for ${store.storeLocation}`} className={styles.chart} /></div>;
}

function StoreCategoryPerformance({ data }: { data: StoresData }) {
  if (!data.categoryPerformance.length) return <div className={styles.state}>Belum ada ringkasan revenue kategori per cabang untuk filter aktif.</div>;
  const stores = data.stores;
  const categories = [...new Set(data.categoryPerformance.map((row) => row.product_category))].sort((a, b) => a.localeCompare(b));
  const values = data.categoryPerformance.map((row) => chartCoordinate(row.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai revenue kategori berada di luar rentang chart yang aman.</div>;
  const byStoreCategory = new Map(data.categoryPerformance.map((row) => [`${row.store_id}:${row.product_category}`, row]));
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 16, right: 18, bottom: 52, left: 76, containLabel: true },
    tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" }, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatMoney(value.toFixed(2)) : "N/A" },
    xAxis: { type: "category", data: stores.map((store) => store.storeLocation), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 0 } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: categories.map((category) => ({ name: category, type: "bar" as const, stack: "category-revenue", barMaxWidth: 54, itemStyle: { color: categoryChartColor(category) }, data: stores.map((store) => { const row = byStoreCategory.get(`${store.storeId}:${category}`); return row ? chartCoordinate(row.revenue, "money") : null; }) })),
  };
  return <><EChart option={option} label="Store revenue stacked by product category" className={styles.categoryChart} /><div className={styles.categoryLegend} aria-label="Product category legend">{categories.map((category) => <span key={category}><i className={styles.swatch} style={{ backgroundColor: categoryChartColor(category) }} />{category}</span>)}</div><p className={styles.footnote}>Nilai menunjukkan revenue kategori per cabang dari hasil API. Data yang tidak tersedia tetap kosong.</p></>;
}

function StorePeakHours({ data, selectedId }: { data: StoresData; selectedId: string }) {
  if (!data.peakHours.length || !data.stores.length) return <div className={styles.state}>Belum ada data transaksi per jam untuk filter ini.</div>;
  const store = data.stores.find((item) => item.storeId === selectedId) ?? data.stores.find((item) => item.revenueRank === 1) ?? data.stores[0];
  const storeRows = data.peakHours.filter((row) => row.store_id === store.storeId);
  const observedHours = [...new Set(data.peakHours.map((row) => row.hour))].sort((a, b) => a - b);
  const byStoreHour = new Map(storeRows.map((row) => [row.hour, row]));
  const counts = storeRows.map((row) => chartCoordinate(row.transactions, "integer"));
  if (counts.some((value) => value === null)) return <div className={styles.state}>Jumlah transaksi per jam berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 14, right: 18, bottom: 34, left: 66, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (params: unknown) => {
      const point = Array.isArray(params) ? params[0] as { dataIndex?: number } | undefined : undefined;
      const hour = typeof point?.dataIndex === "number" ? observedHours[point.dataIndex] : undefined;
      const row = hour === undefined ? undefined : byStoreHour.get(hour);
      return row ? `${escapeHtml(store.storeLocation)} · ${String(row.hour).padStart(2, "0")}:00<br/>Transactions: ${formatInteger(row.transactions)}` : "";
    } },
    xAxis: { type: "category", data: observedHours.map((hour) => `${String(hour).padStart(2, "0")}:00`), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: Math.max(0, Math.ceil(observedHours.length / 9) - 1), hideOverlap: true } },
    yAxis: { type: "value", min: 0, name: "Transactions", nameLocation: "middle", nameGap: 42, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: store.storeLocation, type: "line", connectNulls: false, data: observedHours.map((hour) => { const row = byStoreHour.get(hour); return row ? chartCoordinate(row.transactions, "integer") : null; }), showSymbol: observedHours.length <= 12, symbolSize: 5, smooth: false, lineStyle: { color: colorForStore(store.storeLocation), width: 2.5 }, itemStyle: { color: colorForStore(store.storeLocation) } }],
  };
  const peak = storeRows.find((row) => row.rank === 1) ?? null;
  return <div className={styles.peakContent}><EChart option={option} label={`Observed hourly transactions for ${store.storeLocation}; missing hours are gaps`} className={styles.chart} /><p className={styles.peakSummary}><span>{store.storeLocation} peak hour</span><strong>{peak ? `${String(peak.hour).padStart(2, "0")}:00 · ${formatInteger(peak.transactions)} transaksi` : "Tidak tersedia"}</strong></p><p className={styles.footnote}>Jam tanpa catatan tetap ditampilkan sebagai celah. Waktu transaksi bukan jadwal resmi operasional cabang.</p></div>;
}

function BenchmarkTable({ data }: { data: StoresData }) {
  if (!data.stores.length) return <div className={styles.state}>Belum ada data pembanding cabang pada filter aktif.</div>;
  return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Rank</th><th scope="col">Store</th><th scope="col">Revenue (USD)</th><th scope="col">Revenue share</th><th scope="col">Transactions</th><th scope="col">Units</th><th scope="col">Avg transaction (USD)</th><th scope="col">Avg units / transaction</th><th scope="col">Avg daily revenue (USD)</th><th scope="col">Avg daily transactions</th></tr></thead><tbody>{data.stores.map((store) => <tr key={store.storeId}><td>{store.revenueRank}</td><td>{store.storeLocation}</td><td>{formatMoney(store.revenue)}</td><td>{formatPercent(store.contributionPercent)}</td><td>{formatInteger(store.transactions)}</td><td>{formatInteger(store.quantity)}</td><td>{formatMoney(store.averageTransactionValue)}</td><td title={store.averageUnitsPerTransaction ?? "N/A"}>{formatRatio(store.averageUnitsPerTransaction)}</td><td>{formatMoney(store.averageDailyRevenue)}</td><td title={store.averageDailyTransactions ?? "N/A"}>{formatRatio(store.averageDailyTransactions)}</td></tr>)}</tbody></table></div>;
}

export function StoresDashboard() {
  const searchParams = useSearchParams();
  const [metric, setMetric] = useState<StoreComparisonMetric>("revenue");
  const [trendStoreId, setTrendStoreId] = useState<string | null>(null);
  const [peakStoreId, setPeakStoreId] = useState<string | null>(null);
  const search = canonicalFilterSearch(searchParams.toString());
  const query = useQuery({
    queryKey: queryKeys.stores(search),
    queryFn: ({ signal }) => fetchApiData(`/api/v1/stores${search ? `?${search}` : ""}`, storesResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const data = query.data?.data;
  const selectedMetricDescription = metric === "revenue" ? "revenue" : metric === "transactions" ? "jumlah transaksi" : metric === "quantity" ? "unit terjual" : "nilai rata-rata transaksi";

  if (query.isPending) return <div className={styles.state} role="status" aria-live="polite">Memuat analitik cabang…</div>;
  if (query.isError || !data) return <section className={styles.error} role="alert"><h2>Store data is unavailable</h2><p>Data cabang belum dapat dimuat. {getSafeApiErrorMessage(query.error)}</p><button type="button" onClick={() => void query.refetch()}>Coba lagi</button></section>;

  const defaultStore = data.stores.find((store) => store.revenueRank === 1) ?? data.stores[0];
  const effectiveTrendStoreId = data.stores.some((store) => store.storeId === trendStoreId) ? trendStoreId! : defaultStore?.storeId ?? "";
  const effectivePeakStoreId = data.stores.some((store) => store.storeId === peakStoreId) ? peakStoreId! : defaultStore?.storeId ?? "";
  return <main className={styles.page}>
    <section className={styles.summaryGrid} aria-label="Selected-context store summary">
      <SummaryCard label="Revenue" value={formatMoney(data.summary.revenue)} note="Total pada filter terpilih" />
      <SummaryCard label="Transactions" value={formatInteger(data.summary.transactions)} note="ID transaksi tercatat" />
      <SummaryCard label="Units sold" value={formatInteger(data.summary.quantity)} note="Total unit pada transaksi" />
      <SummaryCard label="Active stores" value={formatInteger(String(data.stores.length))} note="Cabang dengan data pada filter ini" />
    </section>

    <section aria-labelledby="store-card-heading"><div className={styles.sectionHeading}><h2 id="store-card-heading">Store performance</h2><p>{data.summary.calendarDays ?? "N/A"} hari kalender pada rentang terpilih</p></div><StoreCards data={data} /></section>

    <div className={styles.grid}>
      <Panel title="Store comparison" description={`Bandingkan ${selectedMetricDescription} pada skala yang dimulai dari nol.`} className={styles.span7} action={<div className={styles.metricToggle} role="group" aria-label="Store comparison metric">{comparisonMetrics.map((item) => <button key={item.value} type="button" aria-pressed={metric === item.value} onClick={() => setMetric(item.value)}>{item.label}</button>)}</div>}><StoreComparison data={data} metric={metric} /></Panel>
      <Panel title="Revenue contribution" description="Porsi revenue tiap cabang dalam filter aktif." className={styles.span5}><StoreShare data={data} /></Panel>
      <Panel title="Store revenue trend" description="Revenue bulanan untuk cabang yang dipilih." className={styles.span12} action={<StoreSelector stores={data.stores} selectedId={effectiveTrendStoreId} onSelect={setTrendStoreId} label="Store" />}><StoreRevenueTrend data={data} selectedId={effectiveTrendStoreId} /></Panel>
      <Panel title="Category performance by store" description="Revenue kategori produk untuk setiap cabang." className={styles.span6}><StoreCategoryPerformance data={data} /></Panel>
      <Panel title="Observed peak hours" description="Jumlah transaksi berdasarkan jam yang tercatat." className={styles.span6} action={<StoreSelector stores={data.stores} selectedId={effectivePeakStoreId} onSelect={setPeakStoreId} label="Store" />}><StorePeakHours data={data} selectedId={effectivePeakStoreId} /></Panel>
      <Panel title="Store benchmarking" description="Agregat server dalam urutan peringkat revenue. Rata-rata harian menggunakan jumlah hari kalender pada rentang filter." className={styles.span12}><BenchmarkTable data={data} /></Panel>
    </div>
  </main>;
}
