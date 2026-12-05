"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useSearchParams } from "next/navigation";
import { EChart } from "@/components/charts/echart";
import { sequentialChartPalette } from "@/components/charts/chart-palettes";
import { fetchApiData, getSafeApiErrorMessage, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, queryKeys } from "@/lib/frontend/query-keys";
import { overviewResponseSchema, type OverviewData } from "@/lib/frontend/overview-contract";
import { salesResponseSchema, type SalesData, type SalesPeriod } from "@/lib/frontend/sales-contract";
import styles from "./sales-dashboard.module.css";

const periods: Array<{ key: SalesPeriod; label: string }> = [
  { key: "daily", label: "Daily" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
  { key: "quarterly", label: "Quarterly" },
];

function formatMoney(value: string | null) {
  if (value === null) return "N/A";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "N/A";
  const [, sign, whole, fraction = ""] = match;
  try {
    let cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") cents += 1n;
    const major = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const minor = (cents % 100n).toString().padStart(2, "0");
    return `${sign && cents > 0n ? "-" : ""}$${major}.${minor}`;
  } catch { return "N/A"; }
}

function formatInteger(value: string | null) {
  if (value === null || !/^\d+$/.test(value)) return "N/A";
  try { return BigInt(value).toLocaleString("en-US"); } catch { return "N/A"; }
}

function formatPercent(value: string | null, signed = false) {
  if (value === null) return "N/A";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "N/A";
  const [, sign, whole, fraction = ""] = match;
  try {
    let hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") hundredths += 1n;
    const prefix = sign && hundredths > 0n ? "-" : signed && hundredths > 0n ? "+" : "";
    return `${prefix}${(hundredths / 100n).toString()}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
  } catch { return "N/A"; }
}

function formatFixedDecimal(value: string | null, decimals: number) {
  if (value === null) return "N/A";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "N/A";
  const [, sign, whole, fraction = ""] = match;
  try {
    const scale = 10n ** BigInt(decimals);
    let rounded = BigInt(whole) * scale + BigInt(fraction.padEnd(decimals, "0").slice(0, decimals));
    if (fraction[decimals] && fraction[decimals] >= "5") rounded += 1n;
    const prefix = sign && rounded > 0n ? "-" : "";
    return `${prefix}${(rounded / scale).toString()}.${(rounded % scale).toString().padStart(decimals, "0")}`;
  } catch { return "N/A"; }
}

function formatMonthLabel(periodStart: string) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(periodStart);
  if (!match) return periodStart;
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

function formatPeriodLabel(periodLabel: string, periodStart: string, granularity: SalesPeriod, includeYear = false) {
  if (granularity === "daily") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(periodStart);
    if (!match) return periodLabel;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return new Intl.DateTimeFormat("en-US", includeYear
      ? { month: "short", day: "numeric", year: "2-digit", timeZone: "UTC" }
      : { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
  }
  if (granularity === "weekly") {
    const match = /^\d{4}-W(\d{2})$/.exec(periodLabel);
    return match ? `W${match[1]} '${periodLabel.slice(2, 4)}` : periodLabel;
  }
  if (granularity === "monthly") {
    const match = /^(\d{4})-(\d{2})$/.exec(periodLabel);
    if (!match) return periodLabel;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    return `${new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(date)} '${match[1].slice(2)}`;
  }
  const quarter = /^(\d{4})-Q([1-4])$/.exec(periodLabel);
  return quarter ? `Q${quarter[2]} '${quarter[1].slice(2)}` : periodLabel;
}

function growthTone(value: string | null) {
  if (value === null) return "neutral";
  const direction = compareDecimal(value, "0");
  return direction > 0 ? "positive" : direction < 0 ? "negative" : "neutral";
}

function toCoordinate(value: string, kind: "money" | "integer" | "ratio"): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  if (kind === "money" && (number < 0 || !Number.isSafeInteger(Math.round(number * 100)))) return null;
  if (kind === "integer" && (number < 0 || !Number.isSafeInteger(number))) return null;
  if (kind === "ratio" && Math.abs(number) > 1_000_000) return null;
  return number;
}

function compareDecimal(left: string, right: string) {
  const scaled = (value: string) => {
    const negative = value.startsWith("-");
    const unsigned = negative ? value.slice(1) : value;
    const [whole, fraction = ""] = unsigned.split(".");
    return (negative ? -1n : 1n) * (BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0").slice(0, 6)));
  };
  const a = scaled(left);
  const b = scaled(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function periodRows(data: SalesData, selectedPeriod: SalesPeriod) {
  return data[selectedPeriod].map((point) => {
    if (!data.range || selectedPeriod === "daily") return { ...point, partial: false };
    const start = point.periodStart;
    let bucketEnd = start;
    if (selectedPeriod === "weekly") {
      const date = new Date(`${start}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + 6);
      bucketEnd = date.toISOString().slice(0, 10);
    } else if (selectedPeriod === "monthly") {
      const [year, month] = start.split("-").map(Number);
      bucketEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    } else {
      const year = Number(start.slice(0, 4));
      const month = Number(start.slice(5, 7));
      const quarter = Math.ceil(month / 3);
      bucketEnd = new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
    }
    return { ...point, partial: start < data.range.startDate || bucketEnd > data.range.endDate };
  });
}

function CumulativeRevenueChart({ data, loading, error }: { data: OverviewData | undefined; loading: boolean; error: unknown }) {
  if (loading) return <div className={styles.state} role="status">Memuat pendapatan kumulatif…</div>;
  if (error || !data) return <div className={styles.state}>Data pendapatan kumulatif bulanan belum tersedia.</div>;
  if (data.metrics.transactions === "0" || !data.monthlyRevenue.length) return <div className={styles.state}>Tidak ada tren kumulatif bulanan yang sesuai dengan filter.</div>;
  const points = data.monthlyRevenue;
  if (points.some((point) => point.cumulativeRevenue === undefined)) return <div className={styles.state}>Seri pendapatan kumulatif bulanan belum tersedia dari layanan analitik.</div>;
  const coordinates = points.map((point) => toCoordinate(point.cumulativeRevenue!, "money"));
  if (coordinates.some((value) => value === null)) return <div className={styles.state}>Nilai pendapatan kumulatif di luar rentang tampilan. Nilai aslinya tidak diubah.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 14, right: 14, bottom: 34, left: 70, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatMoney(value.toFixed(2)) : "N/A" },
    xAxis: { type: "category", data: points.map((point) => formatPeriodLabel(point.periodLabel, point.periodStart, "monthly")), axisTick: { show: false }, axisLabel: { color: "#62665D", hideOverlap: true } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: "Cumulative monthly revenue", type: "line", data: coordinates, showSymbol: points.length <= 20, symbolSize: 5, smooth: false, lineStyle: { color: sequentialChartPalette.orange, width: 2 }, itemStyle: { color: sequentialChartPalette.orange }, areaStyle: { color: "rgba(255,166,77,0.2)" } }],
  };
  return <EChart option={option} label="Cumulative monthly revenue in US dollars, calculated by the Overview service" className={styles.compactChart} />;
}

function MetricCard({ label, value, note, primary = false, valueTitle }: { label: string; value: string; note: string; primary?: boolean; valueTitle?: string }) {
  return <article className={`${styles.metric} ${primary ? styles.metricPrimary : ""}`}><span className={styles.metricLabel}>{label}</span><strong title={valueTitle}>{value}</strong><small>{note}</small></article>;
}

function PeriodMetricCard({ label, point, note, partial = false }: { label: string; point: SalesData["bestPeriod"]; note: string; partial?: boolean }) {
  return <article className={`${styles.metric} ${styles.periodMetric}`}>
    <span className={styles.metricLabel}>{label}</span>
    {point ? <><strong>{formatMoney(point.revenue)}</strong><span className={styles.periodMonth}>{formatMonthLabel(point.periodStart)}{partial ? " · partial" : ""}</span><small>{note}</small></> : <><strong>N/A</strong><small>Belum ada bulan bertransaksi pada filter ini.</small></>}
  </article>;
}

function PeriodComparison({ comparison }: { comparison: SalesData["comparison"] }) {
  if (!comparison || comparison.status === "comparison_unavailable" || comparison.comparisonRevenue === null) {
    return <div className={styles.comparisonEmpty}>Pilih rentang tanggal pada filter global agar periode pembanding yang sesuai tersedia.</div>;
  }
  const current = toCoordinate(comparison.currentRevenue, "money");
  const previous = toCoordinate(comparison.comparisonRevenue, "money");
  if (current === null || previous === null) return <div className={styles.comparisonEmpty}>Nilai pendapatan pembanding tidak dapat ditampilkan untuk rentang ini.</div>;
  const maximum = Math.max(current, previous);
  const currentWidth = maximum > 0 ? `${(current / maximum) * 100}%` : "0%";
  const previousWidth = maximum > 0 ? `${(previous / maximum) * 100}%` : "0%";
  const growthClass = growthTone(comparison.growthPercent) === "positive" ? styles.positive : growthTone(comparison.growthPercent) === "negative" ? styles.negative : styles.neutral;
  return <>
    <div className={styles.comparisonBars}>
      <div className={styles.comparisonBarRow}>
        <span>Current period · {comparison.currentPeriod.startDate} – {comparison.currentPeriod.endDate}</span>
        <div className={styles.comparisonBarTrack}><span className={styles.currentBar} style={{ width: currentWidth }} /></div>
        <strong>{formatMoney(comparison.currentRevenue)}</strong>
      </div>
      <div className={styles.comparisonBarRow}>
        <span>Previous period · {comparison.comparisonPeriod.startDate} – {comparison.comparisonPeriod.endDate}</span>
        <div className={styles.comparisonBarTrack}><span className={styles.previousBar} style={{ width: previousWidth }} /></div>
        <strong>{formatMoney(comparison.comparisonRevenue)}</strong>
      </div>
    </div>
    <div className={styles.comparisonResults}>
      <div><span>Revenue change</span><strong>{formatMoney(comparison.revenueChange)}</strong></div>
      <div><span>Growth</span><strong className={growthClass}>{comparison.status === "available" ? formatPercent(comparison.growthPercent, true) : "N/A"}</strong></div>
    </div>
    {comparison.status === "zero_denominator" ? <p className={styles.footnote}>Pendapatan periode sebelumnya nol, sehingga persentase pertumbuhan tidak tersedia.</p> : null}
  </>;
}

function Panel({ title, description, className, action, children }: { title: string; description: string; className: string; action?: ReactNode; children: ReactNode }) {
  return <section className={`${styles.panel} ${className}`}><header className={styles.panelHeader}><div><h2>{title}</h2><p>{description}</p></div>{action}</header>{children}</section>;
}

function RevenueChart({ rows, granularity }: { rows: ReturnType<typeof periodRows>; granularity: SalesPeriod }) {
  if (!rows.length || rows.every((row) => row.transactions === "0")) return <div className={styles.state}>Tidak ada periode pendapatan yang sesuai dengan filter saat ini.</div>;
  const chartValues = rows.map((row) => toCoordinate(row.revenue, "money"));
  if (chartValues.some((value) => value === null)) return <div className={styles.state}>Pendapatan di luar rentang tampilan. Nilai tepat tetap tersedia pada tabel ringkasan.</div>;
  const includeYear = new Set(rows.map((row) => row.periodStart.slice(0, 4))).size > 1;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    grid: { top: 14, right: 14, bottom: granularity === "daily" ? 48 : 34, left: 70, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF", fontFamily: "Geist, sans-serif" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatMoney(value.toFixed(2)) : "N/A" },
    xAxis: { type: "category", data: rows.map((row) => `${formatPeriodLabel(row.periodLabel, row.periodStart, granularity, includeYear)}${row.partial ? " · partial" : ""}`), axisTick: { show: false }, axisLine: { lineStyle: { color: "#E3E5DF" } }, axisLabel: { color: "#62665D", hideOverlap: true, rotate: granularity === "daily" ? 30 : 0 } },
    yAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 10 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `$${Math.round(value / 1000)}k` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: "Revenue", type: "line", data: chartValues, showSymbol: rows.length <= 20, symbolSize: 6, smooth: false, lineStyle: { color: sequentialChartPalette.orange, width: 2.5 }, itemStyle: { color: sequentialChartPalette.orange }, areaStyle: { color: "rgba(255,210,166,0.34)" } }],
  };
  return <EChart option={option} label={`${granularity} revenue trend in US dollars`} className={styles.chart} />;
}

function GrowthChart({ data }: { data: SalesData }) {
  if (data.metrics.transactions === "0" || !data.monthlyGrowth.length) return <div className={styles.state}>Pertumbuhan bulanan belum tersedia karena tidak ada transaksi yang cocok.</div>;
  const values = data.monthlyGrowth.map((point) => point.revenueGrowthPercent == null ? null : toCoordinate(point.revenueGrowthPercent, "ratio"));
  const invalid = values.some((value, index) => data.monthlyGrowth[index].revenueGrowthPercent != null && value === null);
  if (invalid) return <div className={styles.state}>Nilai pertumbuhan di luar rentang tampilan. Nilai periode tetap tersedia pada tabel ringkasan.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 24, right: 12, bottom: 34, left: 48, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? formatPercent(value.toString(), true) : "N/A" },
    xAxis: { type: "category", data: data.monthlyGrowth.map((point) => formatPeriodLabel(point.periodLabel, point.periodStart, "monthly")), axisTick: { show: false }, axisLabel: { color: "#62665D", hideOverlap: true } },
    yAxis: { type: "value", axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: "Change vs previous month", type: "bar", data: values.map((value) => value === null ? null : { value, itemStyle: { color: value < 0 ? "#E58A62" : value > 0 ? "#F97316" : "#8B8D85", borderRadius: value >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] }, label: { show: true, position: value >= 0 ? "top" : "bottom", color: value < 0 ? "#9A4D34" : value > 0 ? "#C2410C" : "#62665D", fontSize: 9, formatter: formatPercent(value.toString(), true) } }), barMaxWidth: 30, markLine: { symbol: "none", lineStyle: { color: "#8B8D85", type: "dashed" }, data: [{ yAxis: 0 }] } }],
  };
  return <><EChart option={option} label="Monthly revenue percentage change versus the previous displayed month" className={styles.compactChart} /><p className={styles.footnote}>Perubahan membandingkan periode bulanan dengan bulan sebelumnya. N/A tidak dianggap nol.</p></>;
}

function SeriesChart({ rows, metric, granularity }: { rows: ReturnType<typeof periodRows>; metric: "quantity" | "transactions"; granularity: SalesPeriod }) {
  const label = metric === "quantity" ? "Units sold" : "Recorded transactions";
  if (!rows.length || rows.every((row) => row.transactions === "0")) return <div className={styles.state}>Tidak ada periode {metric === "quantity" ? "unit terjual" : "transaksi tercatat"} yang cocok dengan filter.</div>;
  const values = rows.map((row) => toCoordinate(metric === "quantity" ? row.quantity : row.transactions, "integer"));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai {metric === "quantity" ? "unit terjual" : "transaksi tercatat"} di luar rentang tampilan. Nilai tepat tetap tersedia pada tabel.</div>;
  const includeYear = new Set(rows.map((row) => row.periodStart.slice(0, 4))).size > 1;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 18, right: 14, bottom: 36, left: 72, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? formatInteger(String(value)) : "N/A" },
    xAxis: { type: "category", data: rows.map((row) => `${formatPeriodLabel(row.periodLabel, row.periodStart, granularity, includeYear)}${row.partial ? " · partial" : ""}`), axisTick: { show: false }, axisLabel: { color: "#62665D", hideOverlap: true, rotate: granularity === "daily" && rows.length > 40 ? 30 : 0 } },
    yAxis: { type: "value", min: 0, name: label, nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: label, type: "line", data: values, showSymbol: rows.length <= 20, symbolSize: 5, smooth: false, lineStyle: { color: metric === "quantity" ? sequentialChartPalette.lightOrange : sequentialChartPalette.orange, width: 2 }, itemStyle: { color: metric === "quantity" ? sequentialChartPalette.lightOrange : sequentialChartPalette.orange }, areaStyle: { color: metric === "quantity" ? "rgba(255,210,166,0.28)" : "rgba(255,166,77,0.16)" } }],
  };
  return <EChart option={option} label={`${label} by selected sales period`} className={styles.compactChart} />;
}

export function SalesDashboard() {
  const searchParams = useSearchParams();
  const [period, setPeriod] = useState<SalesPeriod>("monthly");
  const search = canonicalFilterSearch(searchParams.toString());
  const query = useQuery({
    queryKey: queryKeys.sales(search),
    queryFn: ({ signal }) => fetchApiData(`/api/v1/sales${search ? `?${search}` : ""}`, salesResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const overviewQuery = useQuery({
    queryKey: queryKeys.overview(search),
    queryFn: ({ signal }) => fetchApiData(`/api/v1/overview${search ? `?${search}` : ""}`, overviewResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const data = query.data?.data;
  const rows = useMemo(() => data ? periodRows(data, period) : [], [data, period]);
  const monthlyRows = useMemo(() => data ? periodRows(data, "monthly") : [], [data]);

  if (query.isPending) return <div className={styles.state} role="status" aria-live="polite">Memuat analitik penjualan…</div>;
  if (query.isError || !data) return <section className={styles.error} role="alert"><h2>Sales data is unavailable</h2><p>Data penjualan belum dapat dimuat. Coba muat ulang halaman.</p><button type="button" onClick={() => void query.refetch()}>Try again</button></section>;

  const growth = data.comparison;
  const best = data.bestPeriod;
  const lowest = data.lowestPeriod;
  const bestPartial = best ? monthlyRows.find((row) => row.periodStart === best.periodStart)?.partial ?? false : false;
  const lowestPartial = lowest ? monthlyRows.find((row) => row.periodStart === lowest.periodStart)?.partial ?? false : false;
  const selectedPeriodLabel = periods.find((item) => item.key === period)?.label.toLowerCase() ?? "period";
  const currentRangeLabel = data.range ? `${data.range.startDate} – ${data.range.endDate}` : "Tidak ada cakupan transaksi";
  const exactAverageUnits = data.metrics.averageUnitsPerTransaction;

  return <div className={styles.page}>
    <div className={styles.pageContext}>
      <p>Pendapatan dan volume penjualan pada filter aktif · {currentRangeLabel}</p>
      {query.isFetching ? <span className={styles.updating} role="status">Memperbarui data…</span> : null}
    </div>

    <section className={`${styles.metrics} ${styles.metricsPrimary}`} aria-label="Sales KPI summary">
      <MetricCard label="Total Revenue" value={formatMoney(data.metrics.revenue)} note={`${data.metrics.calendarDays ?? "N/A"} hari kalender pada rentang terpilih`} primary />
      <MetricCard label="Total Transactions" value={formatInteger(data.metrics.transactions)} note="Jumlah ID transaksi unik" />
    </section>
    <section className={`${styles.metrics} ${styles.metricsThree}`} aria-label="Sales KPI details">
      <MetricCard label="Units Sold" value={formatInteger(data.metrics.quantity)} note="Total unit pada semua transaksi" />
      <MetricCard label="Average Transaction Value" value={formatMoney(data.metrics.averageTransactionValue)} note="Rata-rata pendapatan per transaksi" />
      <MetricCard label="Average Daily Revenue" value={formatMoney(data.metrics.averageDailyRevenue)} note="Menggunakan hari kalender pada rentang terpilih" />
    </section>
    <section className={`${styles.metrics} ${styles.metricsThree}`} aria-label="Sales period leaders and average units">
      <PeriodMetricCard label="Best Sales Month" point={best} note="Pendapatan tertinggi dari bulan yang memiliki transaksi." partial={bestPartial} />
      <PeriodMetricCard label="Lowest Sales Month" point={lowest} note="Mengecualikan bulan tanpa transaksi." partial={lowestPartial} />
      <MetricCard label="Average Units per Transaction" value={formatFixedDecimal(exactAverageUnits, 2)} valueTitle={exactAverageUnits ?? "N/A"} note={`Rata-rata unit per transaksi · nilai penuh: ${exactAverageUnits ?? "N/A"}`} />
    </section>

    <div className={styles.grid}>
      <Panel title="Revenue Trend" description="Perubahan pendapatan pada periode harian, mingguan, bulanan, atau kuartalan." className={styles.wide} action={<div className={styles.selector} role="group" aria-label="Revenue trend granularity">{periods.map((item) => <button key={item.key} type="button" aria-pressed={period === item.key} onClick={() => setPeriod(item.key)}>{item.label}</button>)}</div>}><RevenueChart rows={rows} granularity={period} /></Panel>
      <Panel title="Revenue Change by Month" description="Perubahan bulanan dibandingkan dengan bulan sebelumnya." className={styles.growthPanel}><GrowthChart data={data} /></Panel>
      <Panel title="Selected-period Comparison" description="Perbandingan memakai aturan kalender dari layanan analitik dan mempertahankan filter lain." className={styles.comparisonPanel}>
        <PeriodComparison comparison={growth} />
      </Panel>
      <Panel title="Cumulative Monthly Revenue" description="Akumulasi pendapatan bulanan yang dihitung oleh layanan analitik." className={styles.half}><CumulativeRevenueChart data={overviewQuery.data?.data} loading={overviewQuery.isPending} error={overviewQuery.error} /></Panel>
      <Panel title="Sales Volume" description="Jumlah unit terjual pada setiap periode." className={styles.half}><SeriesChart rows={rows} metric="quantity" granularity={period} /></Panel>
      <Panel title="Recorded Transactions" description="Jumlah ID transaksi unik pada setiap periode." className={styles.transactionsPanel}><SeriesChart rows={rows} metric="transactions" granularity={period} /></Panel>
      <Panel title="Sales Summary" description={`Ringkasan ${selectedPeriodLabel} secara kronologis dengan seluruh nilai pada rentang terpilih.`} className={styles.wide}>
        {rows.length && data.metrics.transactions !== "0" ? <div className={styles.summaryTableWrap}><table className={styles.summaryTable}><thead><tr><th scope="col">Period</th><th scope="col">Revenue (USD)</th><th scope="col">Change vs Previous Period</th><th scope="col">Transactions</th><th scope="col">Units Sold</th></tr></thead><tbody>{rows.map((row) => {
          const change = row.revenueGrowthPercent ?? null;
          const tone = growthTone(change);
          const growthClass = tone === "positive" ? styles.positive : tone === "negative" ? styles.negative : styles.neutral;
          return <tr key={row.periodStart}><td>{row.periodLabel}{row.partial ? " · partial" : ""}</td><td>{formatMoney(row.revenue)}</td><td className={growthClass} title={change ?? "N/A"}>{formatPercent(change, true)}</td><td>{formatInteger(row.transactions)}</td><td>{formatInteger(row.quantity)}</td></tr>;
        })}</tbody></table></div> : <div className={styles.state}>Tidak ada ringkasan periode yang sesuai dengan filter ini.</div>}
      </Panel>
    </div>
    {query.isFetching ? <p className={styles.footnote} aria-live="polite">Memperbarui hasil sesuai filter aktif.</p> : null}
  </div>;
}
