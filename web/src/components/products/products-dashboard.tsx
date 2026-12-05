"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { EChart } from "@/components/charts/echart";
import { categoryChartColor, sequentialChartPalette } from "@/components/charts/chart-palettes";
import { fetchApiData, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, invalidateDashboardQueries, queryKeys } from "@/lib/frontend/query-keys";
import { productsResponseSchema, type ProductsData } from "@/lib/frontend/products-contract";
import styles from "./products-dashboard.module.css";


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

function compareMoneyStrings(left: string, right: string) {
  const toCents = (value: string) => {
    const negative = value.startsWith("-");
    const unsigned = negative ? value.slice(1) : value;
    const [whole, fraction = ""] = unsigned.split(".");
    const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    return negative ? -cents : cents;
  };
  const a = toCents(left);
  const b = toCents(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function chartTooltip(raw: unknown, metric: string) {
  const parameter = Array.isArray(raw) ? raw[0] : raw;
  if (typeof parameter !== "object" || parameter === null) return "";
  const item = parameter as Record<string, unknown>;
  const point = typeof item.data === "object" && item.data !== null ? item.data as Record<string, unknown> : {};
  const name = typeof item.name === "string" ? item.name : "Product";
  const exactRevenue = typeof point.exactRevenue === "string" ? point.exactRevenue : null;
  const exactContribution = typeof point.exactContribution === "string" ? point.exactContribution : null;
  const exactQuantity = typeof point.exactQuantity === "string" ? point.exactQuantity : null;
  const value = metric === "Units sold" ? formatInteger(exactQuantity) : formatMoney(exactRevenue);
  return `<strong>${escapeHtml(name)}</strong><div>${escapeHtml(metric)}: ${escapeHtml(value)}</div>${exactContribution === null ? "" : `<div>Contribution: ${escapeHtml(formatPercent(exactContribution))}</div>`}`;
}

function chartCoordinate(value: string, kind: "money" | "integer" | "percent"): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  if (kind === "money" && (parsed < 0 || !Number.isSafeInteger(Math.round(parsed * 100)))) return null;
  if (kind === "integer" && (parsed < 0 || !Number.isSafeInteger(parsed))) return null;
  if (kind === "percent" && (parsed < 0 || parsed > 100)) return null;
  return parsed;
}

function Metric({ label, value, note, featured = false, valueClass = "" }: { label: string; value: string; note: string; featured?: boolean; valueClass?: string }) {
  return <article className={`${styles.kpi} ${featured ? styles.kpiPrimary : ""}`}><span className={styles.kpiLabel}>{label}</span><strong className={valueClass}>{value}</strong><small>{note}</small></article>;
}

function Panel({ title, description, className, action, children }: { title: string; description: string; className: string; action?: ReactNode; children: ReactNode }) {
  return <section className={`${styles.panel} ${className}`}><header className={styles.panelHeader}><div><h2>{title}</h2><p>{description}</p></div>{action}</header>{children}</section>;
}

function CategoryContribution({ data }: { data: ProductsData }) {
  if (!data.categories.length || data.categories.every((row) => row.transactions === "0")) return <div className={styles.state}>Tidak ada kontribusi kategori yang sesuai dengan filter aktif.</div>;
  const values = data.categories.map((row) => chartCoordinate(row.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai pendapatan kategori berada di luar rentang grafik. Nilai tepat tetap tersedia melalui tooltip.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    tooltip: { trigger: "item", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => chartTooltip(raw, "Revenue") },
    series: [{ type: "pie", radius: ["51%", "77%"], center: ["50%", "50%"], avoidLabelOverlap: true, label: { show: false }, itemStyle: { borderColor: "#FFFFFF", borderWidth: 2 }, data: data.categories.map((row) => ({ name: row.productCategory, value: chartCoordinate(row.revenue, "money"), exactRevenue: row.revenue, exactContribution: row.contributionPercent, itemStyle: { color: categoryChartColor(row.productCategory) } })) }],
  };
  return <div className={styles.chartAndLegend}><EChart option={option} label="Revenue contribution by product category" className={styles.donut} /><ul className={styles.legend}>{data.categories.map((row) => <li className={styles.legendRow} key={row.productCategory}><i className={styles.swatch} style={{ backgroundColor: categoryChartColor(row.productCategory) }} /><span>{row.productCategory}</span></li>)}</ul></div>;
}

function ProductTypeRevenueMix({ data }: { data: ProductsData }) {
  if (!data.productTypes.length || data.productTypes.every((row) => row.transactions === "0")) return <div className={styles.state}>Tidak ada tipe produk yang sesuai dengan filter aktif.</div>;
  const rows = [...data.productTypes].sort((left, right) => compareMoneyStrings(right.revenue, left.revenue));
  const values = rows.map((row) => chartCoordinate(row.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai pendapatan tipe produk berada di luar rentang grafik.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    grid: { top: 8, right: 100, bottom: 30, left: 124, containLabel: true },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => chartTooltip(raw, "Revenue") },
    xAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 22, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: rows.map((row) => row.productType), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: "#62665D", width: 112, overflow: "truncate", fontSize: 9 } },
    series: [{ name: "Revenue", type: "bar", data: rows.map((row, index) => ({ name: row.productType, value: values[index], exactRevenue: row.revenue, exactContribution: row.contributionPercent })), barMaxWidth: 21, itemStyle: { color: sequentialChartPalette.orange, borderRadius: [0, 4, 4, 0] }, label: { show: true, position: "right", color: "#62665D", fontSize: 8, formatter: (raw: unknown) => { if (typeof raw !== "object" || raw === null || !("data" in raw)) return ""; const point = raw.data; return typeof point === "object" && point !== null && "exactRevenue" in point && typeof point.exactRevenue === "string" ? formatMoney(point.exactRevenue) : ""; } } }],
  };
  return <div className={styles.productTypeScroll}><div style={{ height: Math.max(230, rows.length * 30) }}><EChart option={option} label="Product type revenue ranked from highest to lowest" className={styles.productTypeChart} /></div></div>;
}
function RankingChart({ rows, metric, title, compactPlot = false }: { rows: ProductsData["revenueRankings"]; metric: "revenue" | "quantity"; title: string; compactPlot?: boolean }) {
  if (!rows.length) return <div className={styles.state}>Belum ada produk terjual untuk ditampilkan pada peringkat ini.</div>;
  const values = rows.map((row) => chartCoordinate(metric === "revenue" ? row.revenue : row.quantity, metric === "revenue" ? "money" : "integer"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai peringkat berada di luar rentang grafik; nilai lengkap tetap tersedia pada tabel produk.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    grid: { top: 8, right: compactPlot ? 76 : 92, bottom: 10, left: compactPlot ? 102 : 132, containLabel: true },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => chartTooltip(raw, metric === "revenue" ? "Revenue" : "Units sold") },
    xAxis: { type: "value", min: 0, axisLabel: { color: "#62665D", hideOverlap: true }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: rows.map((row) => row.productDetail), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: "#62665D", width: compactPlot ? 92 : 120, overflow: "truncate", fontSize: 9 } },
    series: [{ name: title, type: "bar", data: values.map((value, index) => ({ name: rows[index].productDetail, value, exactRevenue: rows[index].revenue, exactQuantity: rows[index].quantity, productId: rows[index].productId })), itemStyle: { color: sequentialChartPalette.orange, borderRadius: [0, 4, 4, 0] }, barMaxWidth: 19, label: { show: true, position: "right", color: "#62665D", fontSize: 8, formatter: (item: unknown) => { if (typeof item !== "object" || item === null || !("data" in item)) return ""; const point = item.data; if (typeof point !== "object" || point === null) return ""; const exact = metric === "revenue" ? ("exactRevenue" in point ? point.exactRevenue : null) : ("exactQuantity" in point ? point.exactQuantity : null); return typeof exact === "string" ? metric === "revenue" ? formatMoney(exact) : formatInteger(exact) : ""; } } }],
  };
  const height = Math.max(275, rows.length * 31);
  return <div className={styles.rankingScroll}><div style={{ height }}><EChart option={option} label={`${title} horizontal product ranking`} className={styles.rankingChart} /></div></div>;
}
function ProductTrend({ data }: { data: ProductsData }) {
  if (!data.productTrend.length || data.productTrend.every((point) => point.transactions === "0")) return <div className={styles.state}>Tidak ada tren bulanan yang sesuai dengan filter aktif.</div>;
  const values = data.productTrend.map((point) => chartCoordinate(point.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai tren pendapatan berada di luar rentang grafik; nilai periode tersedia pada tabel produk.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 18, right: 18, bottom: 35, left: 62, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatMoney(value.toFixed(2)) : "N/A" },
    xAxis: { type: "category", data: data.productTrend.map((point) => point.periodLabel), axisTick: { show: false }, axisLabel: { color: "#62665D" } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 44, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: "Product revenue", type: "line", data: values, showSymbol: true, symbolSize: 6, smooth: false, lineStyle: { color: sequentialChartPalette.orange, width: 2 }, itemStyle: { color: sequentialChartPalette.orange }, areaStyle: { color: "rgba(255,210,166,0.3)" } }],
  };
  return <div className={styles.trendChartWrap}><EChart option={option} label="Monthly revenue trend for products in the active filter context" className={styles.trendChart} /></div>;
}
function MixByStore({ data }: { data: ProductsData }) {
  if (!data.mixByStore.length) return <div className={styles.state}>Tidak ada kombinasi toko dan kategori yang sesuai dengan filter aktif.</div>;
  const stores = [...new Map(data.mixByStore.map((row) => [row.store_id, row.store_location])).entries()];
  const categories = [...new Set(data.mixByStore.map((row) => row.product_category))].sort((a, b) => a.localeCompare(b));
  const values = data.mixByStore.map((row) => chartCoordinate(row.revenue, "money"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai pendapatan per toko berada di luar rentang grafik.</div>;
  const mixByStoreCategory = new Map(data.mixByStore.map((row) => [`${row.store_id}:${row.product_category}`, row]));
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 10, right: 16, bottom: 44, left: 72, containLabel: true },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatMoney(value.toFixed(2)) : "N/A" },
    legend: { show: false }, xAxis: { type: "category", data: stores.map(([, location]) => location), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 0, hideOverlap: true, width: 100, overflow: "truncate" } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: categories.map((category) => ({ name: category, type: "bar" as const, stack: "category-revenue", barMaxWidth: 54, itemStyle: { color: categoryChartColor(category) }, data: stores.map(([storeId]) => { const row = mixByStoreCategory.get(`${storeId}:${category}`); return row ? chartCoordinate(row.revenue, "money") : 0; }) })),
  };
  return <><EChart option={option} label="Stacked store revenue by product category" className={styles.mixChart} /><ul className={styles.mixLegend}>{categories.map((category) => <li className={styles.mixLegendItem} key={category}><i className={styles.swatch} style={{ background: categoryChartColor(category) }} /><span>{category}</span></li>)}</ul><p className={styles.metricFootnote}>Batang menunjukkan pendapatan tiap kategori untuk toko yang ditampilkan.</p></>;
}
function escapeHtml(value: string) {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

function paretoTooltip(raw: unknown) {
  const items = (Array.isArray(raw) ? raw : [raw]).filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null);
  if (!items.length) return "";
  const firstData = typeof items[0].data === "object" && items[0].data !== null ? items[0].data as Record<string, unknown> : {};
  const name = typeof firstData.productDetail === "string" ? firstData.productDetail : String(items[0].name ?? "Product");
  const lines = items.map((item) => {
    const point = typeof item.data === "object" && item.data !== null ? item.data as Record<string, unknown> : {};
    const series = typeof item.seriesName === "string" ? item.seriesName : "Value";
    const exact = typeof point.exactValue === "string" ? point.exactValue : null;
    return `<div>${escapeHtml(series)}: ${series === "Cumulative share" ? escapeHtml(formatPercent(exact)) : escapeHtml(formatMoney(exact))}</div>`;
  }).join("");
  return `<strong>${escapeHtml(name)}</strong>${lines}`;
}

function ParetoChart({ data }: { data: ProductsData }) {
  const rows = data.pareto.products;
  if (!rows.length || rows.every((row) => row.cumulativeContributionPercent === null)) return <div className={styles.state}>Analisis Pareto belum tersedia karena tidak ada kontribusi pendapatan pada filter ini.</div>;
  const revenue = rows.map((row) => chartCoordinate(row.revenue, "money"));
  const cumulative = rows.map((row) => row.cumulativeContributionPercent === null ? null : chartCoordinate(row.cumulativeContributionPercent, "percent"));
  if (revenue.some((value) => value === null) || cumulative.some((value, index) => rows[index].cumulativeContributionPercent !== null && value === null)) return <div className={styles.state}>Nilai Pareto berada di luar rentang grafik.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 25, right: 58, bottom: 48, left: 60, containLabel: true },
    tooltip: { trigger: "axis", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: paretoTooltip },
    legend: { top: 0, textStyle: { color: "#62665D", fontSize: 9 } },
    xAxis: { type: "category", data: rows.map((row) => `#${row.rank}`), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: Math.max(0, Math.ceil(rows.length / 12) - 1), rotate: 0 } },
    yAxis: [{ type: "value", min: 0, name: "Revenue (USD)", nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } }, { type: "value", min: 0, max: 100, name: "Cumulative revenue (%)", nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" ? `${value}%` : "" }, splitLine: { show: false } }],
    series: [
      { name: "Revenue", type: "bar", yAxisIndex: 0, barMaxWidth: 20, data: rows.map((row, index) => ({ value: revenue[index], productDetail: row.productDetail, exactValue: row.revenue, abcClass: row.abcClass, productId: row.productId })), itemStyle: { color: sequentialChartPalette.orange, borderRadius: [3, 3, 0, 0] } },
      { name: "Cumulative share", type: "line", yAxisIndex: 1, data: rows.map((row, index) => ({ value: cumulative[index], productDetail: row.productDetail, exactValue: row.cumulativeContributionPercent, abcClass: row.abcClass, productId: row.productId })), showSymbol: rows.length <= 45, symbolSize: 5, smooth: false, lineStyle: { color: "#252621", width: 2 }, itemStyle: { color: "#252621" }, markLine: { symbol: "none", lineStyle: { color: "#8B8D85", type: "dashed" }, label: { formatter: "80% threshold", color: "#62665D", fontSize: 8 }, data: [{ yAxis: 80 }] } },
    ],
  };
  return <><EChart option={option} label="Pareto chart of product revenue and server-calculated cumulative revenue share" className={styles.chartTall} /><p className={styles.metricFootnote}>Diperlukan {data.pareto.productCountTo80Percent === null ? "N/A" : formatInteger(String(data.pareto.productCountTo80Percent))} produk untuk mencapai 80% pendapatan kumulatif. Peringkat dan kontribusi mengikuti seluruh produk pada filter.</p></>;
}

function AbcSummary({ data }: { data: ProductsData }) {
  const classes = ["A", "B", "C"] as const;
  if (!data.pareto.products.length) return <div className={styles.state}>Tidak ada produk untuk diklasifikasikan pada filter ini.</div>;
  const values = classes.map((key) => data.pareto.classCounts[key]);
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 18, bottom: 20, left: 38, containLabel: true },
    tooltip: { trigger: "axis", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? formatInteger(String(value)) : "N/A" },
    xAxis: { type: "value", min: 0, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: classes.map((key) => `Class ${key}`), axisTick: { show: false }, axisLabel: { color: "#62665D" } },
    series: [{ name: "Products", type: "bar", data: values.map((value, index) => ({ value, itemStyle: { color: ["#F47748", "#547D79", "#8B8D85"][index], borderRadius: [0, 4, 4, 0] } })), barMaxWidth: 22, label: { show: true, position: "right", color: "#62665D" } }],
  };
  return <><EChart option={option} label="Product counts in server-assigned ABC classes" className={styles.compactChart} /><div className={styles.classGrid}>{classes.map((key) => {
    const members = data.pareto.products.filter((row) => row.abcClass === key);
    const end = members[members.length - 1]?.cumulativeContributionPercent ?? null;
    return <article key={key} className={`${styles.classCard} ${key === "A" ? styles.classA : key === "B" ? styles.classB : styles.classC}`}><strong>{formatInteger(String(data.pareto.classCounts[key]))}</strong><span>Class {key} products</span><small>{end === null ? "Cakupan kumulatif N/A" : `Cakupan kumulatif akhir kelas: ${formatPercent(end)}`}</small></article>;
  })}</div><p className={styles.metricFootnote}>Class A mencakup produk dengan kontribusi pendapatan terbesar, Class B berkontribusi menengah, dan Class C berkontribusi lebih kecil.</p></>;
}

export function ProductsDashboard() {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [rankingLimit, setRankingLimit] = useState(10);
  const [rankingMetric, setRankingMetric] = useState<"revenue" | "quantity">("revenue");
  const search = canonicalFilterSearch(searchParams.toString());
  const requestParams = useMemo(() => {
    const params = new URLSearchParams(search);
    params.set("rankingLimit", String(rankingLimit));
    return params.toString();
  }, [search, rankingLimit]);
  const query = useQuery({
    queryKey: queryKeys.products(search, rankingLimit),
    queryFn: ({ signal }) => fetchApiData(`/api/v1/products?${requestParams}`, productsResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const data = query.data?.data;
  const classByProductId = useMemo(() => new Map((data?.pareto.products ?? []).map((row) => [row.productId, row.abcClass])), [data]);

  if (query.isPending) return <div className={styles.state} role="status" aria-live="polite">Memuat analitik produk...</div>;
  if (query.isError || !data) return <section className={styles.error} role="alert"><h2>Data produk belum tersedia</h2><p>Data produk belum dapat dimuat. Silakan coba lagi.</p><button type="button" onClick={() => void query.refetch()}>Coba lagi</button></section>;

  const topProducts = rankingMetric === "revenue" ? data.revenueRankings : data.quantityRankings;
  const bestSelling = data.bestSellingProduct;
  const highestRevenue = data.highestRevenueProduct;

  return <main className={styles.page}>
    <div className={styles.headerActions}>{query.isFetching && <span className={styles.updating} role="status">Memperbarui data...</span>}<button type="button" className={styles.refresh} disabled={query.isFetching} onClick={() => void invalidateDashboardQueries(queryClient)}><RefreshCw size={14} aria-hidden="true" /> Refresh</button></div>

    <section className={styles.kpis} aria-label="Product KPI summary">
      <Metric label="Active products" value={formatInteger(data.activeProducts)} note="Produk berbeda yang memiliki penjualan pada filter ini" featured />
      <Metric label="Best selling product" value={bestSelling?.productDetail ?? "N/A"} note={bestSelling ? `${formatInteger(bestSelling.quantity)} unit - produk ${bestSelling.productId}` : "Belum ada penjualan produk pada filter ini"} valueClass={styles.productLeader} />
      <Metric label="Highest revenue product" value={highestRevenue?.productDetail ?? "N/A"} note={highestRevenue ? `${formatMoney(highestRevenue.revenue)} - produk ${highestRevenue.productId}` : "Belum ada penjualan produk pada filter ini"} valueClass={styles.productLeader} />
      <Metric label="Product categories" value={formatInteger(String(data.categories.length))} note={`${formatInteger(String(data.productTypes.length))} tipe produk pada hasil saat ini`} />
    </section>

    <div className={styles.grid}>
      <Panel title="Category contribution" description="Kontribusi dihitung dari seluruh pendapatan yang sesuai filter, sebelum batas Top N." className={styles.span4}><CategoryContribution data={data} /></Panel>
      <Panel title="Product type revenue mix" description="Batang menunjukkan pendapatan tiap tipe produk. Arahkan kursor untuk melihat nilai tepat dan kontribusi." className={styles.span8}><ProductTypeRevenueMix data={data} /></Panel>

      <Panel title="Top products" description={`Peringkat dari server berdasarkan ${rankingMetric === "revenue" ? "pendapatan" : "unit terjual"}; ID menjaga urutan tetap konsisten saat nilainya sama.`} className={`${styles.span7} ${styles.rankPanel}`} action={<div className={styles.rankOptions}><div className={styles.toggle} role="group" aria-label="Top product ranking metric"><button type="button" aria-pressed={rankingMetric === "revenue"} onClick={() => setRankingMetric("revenue")}>Revenue</button><button type="button" aria-pressed={rankingMetric === "quantity"} onClick={() => setRankingMetric("quantity")}>Units</button></div><label><span className="sr-only">Top and bottom ranking size</span><select className={styles.select} value={rankingLimit} onChange={(event) => setRankingLimit(Number(event.target.value))}><option value={10}>Top 10</option><option value={20}>Top 20</option><option value={50}>Top 50</option><option value={100}>Top 100</option></select></label></div>}><RankingChart rows={topProducts} metric={rankingMetric} title={rankingMetric === "revenue" ? "Revenue" : "Units sold"} /></Panel>
      <Panel title="Bottom revenue products" description="Produk berpendapatan terendah di antara produk yang memiliki penjualan; ini bukan informasi stok atau produk yang tidak terjual." className={`${styles.span5} ${styles.rankPanel}`}><RankingChart rows={data.bottomProducts} metric="revenue" title="Revenue" compactPlot /></Panel>

      <Panel title="Monthly product trend" description="Tren pendapatan produk sesuai filter global. Pilih ID produk pada filter bersama untuk menampilkan seri tertentu." className={`${styles.span7} ${styles.trendPanel}`}><ProductTrend data={data} /></Panel>
      <Panel title="Product mix by store" description="Pendapatan tiap kategori ditampilkan per toko sesuai filter aktif." className={styles.span5}><MixByStore data={data} /></Panel>

      <Panel title="Product Pareto" description="Peringkat mencakup seluruh produk pada filter; garis kontribusi kumulatif dihitung oleh server." className={styles.span8}><ParetoChart data={data} /></Panel>
      <Panel title="ABC classification" description="Kelas produk ditetapkan server berdasarkan kontribusi pendapatan kumulatif." className={styles.span4}><AbcSummary data={data} /></Panel>

      <Panel title="Product performance" description="Ringkasan produk pada seluruh filter aktif, mengikuti peringkat pendapatan dari server. Label kelas juga berasal dari server." className={styles.span12}>
        {data.performance.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Product ID</th><th scope="col">Product</th><th scope="col">Category</th><th scope="col">Type</th><th scope="col">Class</th><th scope="col">Transactions</th><th scope="col">Units</th><th scope="col">Revenue (USD)</th><th scope="col">Revenue share</th><th scope="col">Revenue rank</th><th scope="col">Units rank</th></tr></thead><tbody>{data.performance.map((row) => <tr key={row.productId}><td>{row.productId}</td><td>{row.productDetail}</td><td>{row.productCategory}</td><td>{row.productType}</td><td>{classByProductId.get(row.productId) ?? "N/A"}</td><td>{formatInteger(row.transactions)}</td><td>{formatInteger(row.quantity)}</td><td>{formatMoney(row.revenue)}</td><td>{formatPercent(row.revenueContributionPercent)}</td><td>{formatInteger(String(row.revenueRank))}</td><td>{formatInteger(String(row.quantityRank))}</td></tr>)}</tbody></table></div> : <div className={styles.state}>Tidak ada data performa produk yang sesuai dengan filter aktif.</div>}
      </Panel>
    </div>
  </main>;
}
