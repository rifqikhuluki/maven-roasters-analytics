"use client";

import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { EChartsOption } from "echarts";
import { useSearchParams } from "next/navigation";
import { TrendingDown, TrendingUp } from "lucide-react";
import { EChart } from "@/components/charts/echart";
import { categoryChartColor, sequentialChartPalette } from "@/components/charts/chart-palettes";
import { fetchApiData, getSafeApiErrorMessage, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, queryKeys } from "@/lib/frontend/query-keys";
import { overviewResponseSchema, type OverviewData } from "@/lib/frontend/overview-contract";
import styles from "./overview-dashboard.module.css";

function formatCurrency(value: string | null) {
  if (value === null) return "N/A";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "N/A";
  const [, sign, whole, fraction = ""] = match;
  try {
    let cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    if (fraction[2] && fraction[2] >= "5") cents += 1n;
    const formattedWhole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const formattedCents = (cents % 100n).toString().padStart(2, "0");
    return `${sign && cents > 0n ? "-" : ""}$${formattedWhole}.${formattedCents}`;
  } catch {
    return "N/A";
  }
}

function formatInteger(value: string | null) {
  if (value === null || !/^\d+$/.test(value)) return "N/A";
  try { return BigInt(value).toLocaleString("en-US"); } catch { return "N/A"; }
}

function formatPercent(value: string | null, signed = false) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || Math.abs(numeric) > 1_000_000) return "N/A";
  return `${signed && numeric > 0 ? "+" : ""}${numeric.toFixed(2)}%`;
}

function formatExactPercent(value: string | null) {
  if (value === null) return "N/A";
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return "N/A";
  const [, sign, whole, fraction] = match;
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}%`;
}

function formatChartCurrency(value: unknown) {
  const scalar = Array.isArray(value) ? value[0] : value;
  if (typeof scalar !== "number" || !Number.isFinite(scalar)) return "N/A";
  return formatCurrency(scalar.toFixed(2));
}

function toChartCoordinate(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || !Number.isSafeInteger(Math.round(numeric * 100))) return null;
  return numeric;
}

function escapeTooltipText(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

function monthlyLabel(data: OverviewData, periodStart: string) {
  if (!data.range) return periodStart.slice(0, 7);
  const year = Number(periodStart.slice(0, 4));
  const month = Number(periodStart.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStart = `${periodStart.slice(0, 7)}-01`;
  const monthEnd = `${periodStart.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`;
  const monthName = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  return `${monthName} '${periodStart.slice(2, 4)}${monthStart < data.range.startDate || monthEnd > data.range.endDate ? " · partial" : ""}`;
}

function MetricCard({ label, value, note, featured = false }: { label: string; value: string; note: string; featured?: boolean }) {
  return (
    <article className={`${styles.metricCard} ${featured ? styles.featuredMetric : ""}`}>
      <span className={styles.metricLabel}>{label}</span>
      <strong className={styles.metricValue}>{value}</strong>
      <span className={styles.metricNote}>{note}</span>
    </article>
  );
}

function ChartPanel({ title, subtitle, className, children }: { title: string; subtitle: string; className?: string; children: ReactNode }) {
  return <section className={`${styles.panel} ${className ?? ""}`}>
    <header className={styles.panelHeader}><div><h2>{title}</h2><p>{subtitle}</p></div></header>
    {children}
  </section>;
}

function RevenueTrend({ data }: { data: OverviewData }) {
  const rows = data.monthlyRevenue.map((point) => ({ ...point, displayLabel: monthlyLabel(data, point.periodStart), coordinate: toChartCoordinate(point.revenue) }));
  const chartable = rows.every((row) => row.coordinate !== null);
  const option: EChartsOption = {
    animationDuration: 220,
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    grid: { top: 14, right: 12, bottom: 30, left: 48, containLabel: true },
    tooltip: {
      trigger: "axis" as const,
      confine: true,
      extraCssText: "max-width: 320px; white-space: normal; overflow-wrap: anywhere;",
      backgroundColor: "#252621",
      borderWidth: 0,
      textStyle: { color: "#FFFFFF", fontFamily: "Geist, sans-serif" },
      valueFormatter: (value: unknown) => formatChartCurrency(value),
    },
    xAxis: { type: "category" as const, data: rows.map((row) => row.displayLabel), axisTick: { show: false }, axisLine: { lineStyle: { color: "#E3E5DF" } }, axisLabel: { color: "#62665D", fontSize: 10, hideOverlap: true } },
    yAxis: { type: "value" as const, min: 0, axisLabel: { color: "#62665D", fontSize: 10, formatter: (value: unknown) => `$${Math.round((typeof value === "number" ? value : 0) / 1000)}k` }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: "Revenue", type: "bar" as const, barMaxWidth: 40, data: rows.map((row, index) => ({ value: row.coordinate, itemStyle: { color: index === rows.length - 1 ? sequentialChartPalette.orange : index % 2 ? sequentialChartPalette.lightOrange : sequentialChartPalette.peach, borderRadius: [6, 6, 0, 0] } })) }],
  };

  if (!rows.length) return <div className={styles.chartState}>Belum ada pendapatan bulanan yang sesuai dengan filter ini.</div>;
  if (!chartable) return <div className={styles.chartState}>Nilai pendapatan berada di luar rentang tampilan grafik.</div>;

  return <>
    <EChart option={option} label="Monthly revenue bar chart in US dollars" className={styles.chart} />
    <table className={styles.visuallyHidden}><caption>Exact monthly revenue values</caption><thead><tr><th>Month</th><th>Revenue</th></tr></thead><tbody>{rows.map((row) => <tr key={row.periodStart}><th>{row.displayLabel}</th><td>{formatCurrency(row.revenue)}</td></tr>)}</tbody></table>
    <p className={styles.chartFootnote}>Pendapatan bulanan mengikuti tanggal terpilih. Nilai tepat tersedia saat kursor diarahkan ke batang.</p>
  </>;
}

function CategoryContribution({ data }: { data: OverviewData }) {
  const rows = data.categories.map((category) => ({ ...category, coordinate: toChartCoordinate(category.revenue), color: categoryChartColor(category.productCategory) }));
  const chartable = rows.every((row) => row.coordinate !== null);
  const option: EChartsOption = {
    animationDuration: 220,
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    tooltip: { trigger: "item" as const, confine: true, extraCssText: "max-width: 320px; white-space: normal; overflow-wrap: anywhere;", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF", fontFamily: "Geist, sans-serif" }, formatter: (params) => {
      const point = Array.isArray(params) ? params[0] : params;
      const row = rows[Number(point?.dataIndex)];
      if (!row) return "";
      return `<strong>${escapeTooltipText(row.productCategory)}</strong><br/>Revenue: ${formatCurrency(row.revenue)}<br/>Contribution: ${formatExactPercent(row.contributionPercent)}`;
    } },
    series: [{ type: "pie" as const, radius: ["53%", "74%"], center: ["50%", "48%"], avoidLabelOverlap: true, label: { show: false }, itemStyle: { borderColor: "#FFFFFF", borderWidth: 2 }, data: rows.map((row) => ({ name: row.productCategory, value: row.coordinate, itemStyle: { color: row.color } })) }],
  };

  if (!rows.length) return <div className={styles.chartState}>Belum ada penjualan kategori yang sesuai dengan filter ini.</div>;
  if (!chartable) return <div className={styles.chartState}>Nilai kategori berada di luar rentang tampilan grafik.</div>;

  return <>
    <div className={styles.categoryComposition}>
      <EChart option={option} label="Category revenue contribution donut chart. Hover each segment for exact revenue and share." className={styles.donut} />
      <div className={styles.legendList} aria-label="All product categories">
        {rows.map((row) => <div className={styles.legendRow} key={row.productCategory} title={`${row.productCategory}: ${formatCurrency(row.revenue)}, ${formatExactPercent(row.contributionPercent)}`} aria-label={`${row.productCategory}: ${formatCurrency(row.revenue)} revenue, ${formatExactPercent(row.contributionPercent)} contribution`}>
          <span className={styles.legendName}><i style={{ backgroundColor: row.color }} />{row.productCategory}</span>
        </div>)}
      </div>
    </div>
    <table className={styles.visuallyHidden}><caption>Exact category revenue and contribution</caption><thead><tr><th>Category</th><th>Revenue</th><th>Contribution</th></tr></thead><tbody>{rows.map((row) => <tr key={row.productCategory}><th>{row.productCategory}</th><td>{formatCurrency(row.revenue)}</td><td>{formatExactPercent(row.contributionPercent)}</td></tr>)}</tbody></table>
    <p className={styles.chartFootnote}>Arahkan kursor ke kategori untuk melihat pendapatan dan kontribusi tepat.</p>
  </>;
}

function GrowthSummary({ data }: { data: OverviewData }) {
  const growth = data.growth;
  const activeGrowth = growth?.status === "available" ? growth : null;
  const growthValue = activeGrowth?.growthPercent ?? null;
  const parsedGrowth = growthValue === null ? null : Number(growthValue);
  const value = parsedGrowth !== null && Number.isFinite(parsedGrowth) && Math.abs(parsedGrowth) <= 1_000_000 ? parsedGrowth : null;
  const displayGrowth = value !== null && activeGrowth !== null ? activeGrowth : null;
  const direction = value === null ? "unavailable" : value > 0 ? "up" : value < 0 ? "down" : "flat";
  const Icon = direction === "down" ? TrendingDown : TrendingUp;
  return <section className={styles.growthCard} aria-label="Revenue growth comparison">
    <div className={styles.growthTitle}><span>Revenue Growth</span><span className={`${styles.growthIcon} ${direction === "down" ? styles.negative : ""}`}><Icon size={16} aria-hidden="true" /></span></div>
    <strong className={`${styles.growthValue} ${direction === "down" ? styles.growthNegative : direction === "flat" || direction === "unavailable" ? styles.growthUnavailable : ""}`}>{displayGrowth ? formatPercent(displayGrowth.growthPercent, true) : "N/A"}</strong>
    {displayGrowth ? (
      <p>Perubahan {displayGrowth.currentPeriod.startDate} to {displayGrowth.currentPeriod.endDate} dibanding {displayGrowth.comparisonPeriod.startDate} to {displayGrowth.comparisonPeriod.endDate}.</p>
    ) : <p>{growth?.status === "zero_denominator" ? "Pendapatan periode pembanding bernilai nol." : "Periode pembanding kalender penuh belum tersedia."}</p>}
  </section>;
}

function StoreSummary({ stores }: { stores: OverviewData["stores"] }) {
  if (!stores.length) return <div className={styles.panelState}>Belum ada transaksi cabang yang sesuai.</div>;
  const rows = stores.map((store) => ({ ...store, coordinate: toChartCoordinate(store.revenue) }));
  if (!rows.every((row) => row.coordinate !== null)) return <div className={styles.panelState}>Nilai pendapatan cabang berada di luar rentang tampilan grafik.</div>;
  const option: EChartsOption = {
    animationDuration: 180,
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
    grid: { top: 4, right: 128, bottom: 12, left: 74, containLabel: true },
    xAxis: { type: "value" as const, min: 0, axisLabel: { color: "#62665D", fontSize: 9, formatter: (value: unknown) => `$${Math.round((typeof value === "number" ? value : 0) / 1000)}k` }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category" as const, data: rows.map((row) => row.storeLocation), inverse: true, axisTick: { show: false }, axisLine: { show: false }, axisLabel: { color: "#252621", fontSize: 10, width: 68, overflow: "truncate", margin: 5 } },
    tooltip: { trigger: "axis" as const, confine: true, extraCssText: "max-width: 320px; white-space: normal; overflow-wrap: anywhere;", axisPointer: { type: "shadow" }, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF", fontFamily: "Geist, sans-serif" }, formatter: (params) => {
      const point = Array.isArray(params) ? params[0] : params;
      const row = rows[Number(point?.dataIndex)];
      if (!row) return "";
      return `<strong>${escapeTooltipText(row.storeLocation)}</strong><br/>Revenue: ${formatCurrency(row.revenue)}<br/>Share: ${formatExactPercent(row.contributionPercent)}<br/>Transactions: ${formatInteger(row.transactions)}`;
    } },
    series: [{ name: "Revenue", type: "bar" as const, barMaxWidth: 30, barCategoryGap: "34%", showBackground: true, backgroundStyle: { color: "#FFF3E7", borderRadius: [0, 5, 5, 0] }, label: { show: true, position: "right", distance: 6, color: "#252621", fontSize: 9, formatter: (params) => {
      const row = rows[Number(params.dataIndex)];
      return row ? `${formatCurrency(row.revenue)} · ${formatPercent(row.contributionPercent)}` : "";
    } }, itemStyle: { color: sequentialChartPalette.orange, borderRadius: [0, 5, 5, 0] }, data: rows.map((row) => row.coordinate) }],
  };
  return <>
    <EChart option={option} label="Store revenue horizontal bar chart with zero baseline. Hover for revenue, revenue share, and transaction count." className={styles.storeChart} />
    <table className={styles.visuallyHidden}><caption>Exact store revenue, contribution, and transactions</caption><thead><tr><th>Store</th><th>Revenue</th><th>Share</th><th>Transactions</th></tr></thead><tbody>{rows.map((row) => <tr key={row.storeId}><th>{row.storeLocation}</th><td>{formatCurrency(row.revenue)}</td><td>{formatExactPercent(row.contributionPercent)}</td><td>{formatInteger(row.transactions)}</td></tr>)}</tbody></table>
  </>;
}

function ProductLeader({ title, product, measure }: { title: string; product: OverviewData["topProductByRevenue"]; measure: "revenue" | "quantity" }) {
  if (!product) return <article className={styles.leaderCard}><span>{title}</span><strong>Belum ada produk</strong><small>Filter ini belum memiliki penjualan produk.</small></article>;
  return <article className={styles.leaderCard}>
    <span>{title}</span>
    <strong className={styles.leaderName}>{product.productDetail}</strong>
    <small>{product.productCategory} · {product.productType}</small>
    <b>{measure === "revenue" ? formatCurrency(product.revenue) : `${formatInteger(product.quantity)} units`}</b>
    <small>{measure === "revenue" ? "Pendapatan tertinggi pada filter ini" : "Unit terjual terbanyak pada filter ini"}</small>
  </article>;
}

export function OverviewDashboard() {
  const searchParams = useSearchParams();
  const currentSearch = searchParams.toString();
  const filterSearch = canonicalFilterSearch(currentSearch);
  const query = useQuery({
    queryKey: queryKeys.overview(filterSearch),
    queryFn: ({ signal }) => fetchApiData(`/api/v1/overview${filterSearch ? `?${filterSearch}` : ""}`, overviewResponseSchema, signal),
    staleTime: 30_000,
    retry: (failureCount, error) => shouldRetryApiRequest(failureCount, error),
  });

  if (query.isPending) return <div className={styles.pageState} role="status"><span className={styles.stateSpinner} />Memuat data Overview dari database analitik...</div>;
  if (query.isError) return <section className={styles.errorState} role="alert"><span className={styles.pageEyebrow}>OVERVIEW</span><h2>Overview data is unavailable</h2><p>{getSafeApiErrorMessage(query.error)}</p><button type="button" onClick={() => void query.refetch()}>Try again</button></section>;

  const data = query.data.data;
  const hasTransactions = BigInt(data.metrics.transactions) > 0n;
  const growth = data.growth;

  return <div className={styles.overviewPage}>
    <div className={styles.primaryMetricGrid}>
      <MetricCard featured label="Total Revenue" value={formatCurrency(data.metrics.revenue)} note={`${formatInteger(data.metrics.calendarDays)} hari kalender terpilih`} />
      <GrowthSummary data={data} />
    </div>

    <div className={styles.metricGrid}>
      <MetricCard label="Total Transactions" value={formatInteger(data.metrics.transactions)} note="Jumlah ID transaksi tercatat" />
      <MetricCard label="Units Sold" value={formatInteger(data.metrics.quantity)} note="Total unit pada transaksi" />
      <MetricCard label="Average Transaction Value" value={formatCurrency(data.metrics.averageTransactionValue)} note="Pendapatan per transaksi" />
      <MetricCard label="Average Daily Revenue" value={formatCurrency(data.metrics.averageDailyRevenue)} note={`Rata-rata selama ${formatInteger(data.metrics.calendarDays)} hari`} />
    </div>

    {query.isFetching ? <div className={styles.staleNotice} role="status">Data Overview sedang diperbarui sesuai filter terpilih.</div> : null}

    <div className={styles.analyticsGrid}>
      <ChartPanel title="Monthly Revenue" subtitle="Pendapatan USD per bulan · dimulai dari nol" className={styles.trendPanel}>
        <RevenueTrend data={data} />
      </ChartPanel>
      <ChartPanel title="Category Contribution" subtitle="Porsi pendapatan pada filter terpilih" className={styles.categoryPanel}>
        <CategoryContribution data={data} />
      </ChartPanel>
      <ChartPanel title="Store Performance" subtitle="Pendapatan dan porsi tiap cabang pada filter terpilih" className={styles.storePanel}>
        <StoreSummary stores={data.stores} />
      </ChartPanel>
      <ChartPanel title="Product Leaders" subtitle="Produk teratas berdasarkan pendapatan dan unit" className={styles.productsPanel}>
        <div className={styles.leaderGrid}>
          <ProductLeader title="Highest revenue" product={data.topProductByRevenue} measure="revenue" />
          <ProductLeader title="Best selling" product={data.topProductByQuantity} measure="quantity" />
        </div>
      </ChartPanel>
      <ChartPanel title="Recent Transactions" subtitle="Lima transaksi terbaru yang sesuai filter" className={styles.recentPanel}>
        {!data.recentTransactions.length ? <div className={styles.panelState}>Belum ada transaksi terbaru yang sesuai dengan filter ini.</div> : (
          <div className={styles.transactionTableWrap}>
            <table className={styles.transactionTable}>
              <thead><tr><th>Product</th><th>Store</th><th>Date / time</th><th className={styles.numericCell}>Qty</th><th className={styles.numericCell}>Revenue</th></tr></thead>
              <tbody>{data.recentTransactions.slice(0, 5).map((transaction) => <tr key={transaction.transactionId}>
                <td title={transaction.productDetail}>{transaction.productDetail}</td><td title={transaction.storeLocation}>{transaction.storeLocation}</td>
                <td><time dateTime={`${transaction.date}T${transaction.time}`}>{transaction.date} · {transaction.time}</time></td>
                <td className={styles.numericCell}>{transaction.quantity.toLocaleString("en-US")}</td><td className={styles.numericCell}>{formatCurrency(transaction.revenue)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        )}
        <a className={styles.explorerLink} href={`/dashboard/transactions${filterSearch ? `?${filterSearch}` : ""}`}>Open Transaction Explorer <span aria-hidden="true">→</span></a>
      </ChartPanel>
      <ChartPanel title="Quick Business Insights" subtitle="Ringkasan dari hasil agregasi pada filter terpilih" className={styles.insightsPanel}>
        {!hasTransactions ? <div className={styles.panelState}>Belum ada transaksi yang sesuai, jadi insight belum tersedia.</div> : !data.insights.length ? <div className={styles.panelState}>Belum ada insight tambahan untuk filter ini.</div> : (
          <ul className={styles.insightList}>{data.insights.map((insight, index) => <li key={`${index}-${insight}`}>{insight}</li>)}</ul>
        )}
        {growth?.status === "available" ? <p className={styles.insightContext}>Perbandingan pertumbuhan memakai bulan kalender penuh terbaru, bukan seluruh rentang tanggal yang dipilih.</p> : null}
      </ChartPanel>
    </div>
  </div>;
}
