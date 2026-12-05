"use client";

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { EChartsOption } from "echarts";
import { useSearchParams } from "next/navigation";
import { Activity, Clock3 } from "lucide-react";
import { EChart } from "@/components/charts/echart";
import { fetchApiData, getSafeApiErrorMessage, shouldRetryApiRequest } from "@/lib/frontend/api-client";
import { canonicalFilterSearch, queryKeys } from "@/lib/frontend/query-keys";
import { operationsResponseSchema, type OperationsData } from "@/lib/frontend/operations-contract";
import styles from "./operations-dashboard.module.css";

const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const dayAbbreviations = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const productPalette = ["#F97316", "#729B87", "#819BB5", "#C49A60", "#9C7560", "#A28CB5", "#D58B87", "#688C91", "#B5BC79", "#9299A3", "#D18758", "#7D9270", "#A87385", "#5F93AA", "#B99576", "#8E9B72", "#B07758", "#8480A6", "#CB9B5A", "#71858C"];
const heatColors = ["#F5F5F5", "#FFF1E6", "#FED7AA", "#FDBA74", "#FB923C", "#F97316"];
const timePeriodColors: Readonly<Record<string, string>> = { Morning: "#F97316", Afternoon: "#FB923C", Evening: "#FDBA74", Other: "#FED7AA" };

function money(value: string | null): string {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const negative = value.startsWith("-");
  const parts = (negative ? value.slice(1) : value).split(".");
  try {
    let cents = BigInt(parts[0]) * 100n + BigInt((parts[1] || "").padEnd(2, "0").slice(0, 2));
    if (parts[1]?.[2] && parts[1][2] >= "5") cents += 1n;
    return (negative && cents > 0n ? "-" : "") + "$" + (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + (cents % 100n).toString().padStart(2, "0");
  } catch { return "N/A"; }
}

function integer(value: string | null): string {
  if (value === null || !/^\d+$/.test(value)) return "N/A";
  try { return BigInt(value).toLocaleString("en-US"); } catch { return "N/A"; }
}

function ratio(value: string | null): string {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return "N/A";
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= 1_000_000 ? parsed.toFixed(2) : "N/A";
}

function coordinate(value: string, whole: boolean): number | null {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || (whole && !Number.isSafeInteger(parsed))) return null;
  if (!whole && !Number.isSafeInteger(Math.round(parsed * 100))) return null;
  return parsed;
}

function productColor(id: string): string {
  try { return productPalette[Number(BigInt(id) % BigInt(productPalette.length))]; } catch { return productPalette[0]; }
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character] || character);
}

function Panel({ title, description, className, action, children }: { title: string; description: string; className: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.panel + " " + className}><header className={styles.panelHeader}><div><h2>{title}</h2><p>{description}</p></div>{action}</header>{children}</section>;
}

function Metric({ label, value, note, featured = false }: { label: string; value: string; note: string; featured?: boolean }) {
  return <article className={styles.metric + (featured ? " " + styles.metricFeatured : "")}><div className={styles.metricHeading}><span>{label}</span>{featured ? <Clock3 size={15} aria-hidden="true" /> : null}</div><strong>{value}</strong><small>{note}</small></article>;
}

function PeakMetrics({ data }: { data: OperationsData }) {
  const weekday = data.weekdayWeekend.find((row) => row.day_type === "Weekday");
  const weekend = data.weekdayWeekend.find((row) => row.day_type === "Weekend");
  const peak = data.peakHour;
  const busiest = data.busiestDay;
  const peakLabel = peak ? String(peak.hour).padStart(2, "0") + ":00–" + String(peak.hour).padStart(2, "0") + ":59" : "N/A";
  return <section className={styles.metrics} aria-label="Operational demand summary">
    <Metric label="Peak transaction hour" value={peakLabel} note={peak ? integer(peak.transactions) + " transaksi tercatat; bukan jumlah pengunjung atau jam operasional resmi" : "Belum ada jam puncak pada filter ini"} featured />
    <Metric label="Busiest day" value={busiest?.day_name ?? "N/A"} note={busiest ? ratio(busiest.average_daily_transactions) + " transaksi per hari dari " + integer(busiest.calendar_days) + " hari kalender" : "Rentang tanggal belum tersedia"} />
    <Metric label="Weekday average" value={weekday ? ratio(weekday.average_daily_transactions) + " / day" : "N/A"} note={integer(weekday?.calendar_days ?? null) + " hari kalender kerja"} />
    <Metric label="Weekend average" value={weekend ? ratio(weekend.average_daily_transactions) + " / day" : "N/A"} note={integer(weekend?.calendar_days ?? null) + " hari kalender akhir pekan"} />
  </section>;
}

function DayHourHeatmap({ data }: { data: OperationsData }) {
  if (!data.dayHour.length) return <div className={styles.state}>Data transaksi per hari dan jam belum tersedia untuk filter ini.</div>;
  const plotted = data.dayHour.map((row) => ({ row, value: coordinate(row.transactions, true) }));
  if (plotted.some((item) => item.value === null)) return <div className={styles.state}>Jumlah transaksi berada di luar rentang chart yang aman.</div>;
  const maximum = Math.max(...plotted.map((item) => item.value || 0));
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 14, bottom: 24, left: 78, containLabel: true },
    tooltip: { position: "top", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const row = plotted[index]?.row;
      return row ? row.day_name + " · " + String(row.hour).padStart(2, "0") + ":00–" + String(row.hour).padStart(2, "0") + ":59<br/>Transactions: " + integer(row.transactions) : "Data tidak tersedia";
    } },
    visualMap: { show: false, type: "continuous", min: 0, max: maximum > 0 ? maximum : 1, calculable: false, orient: "horizontal", left: "center", bottom: 2, itemWidth: 220, itemHeight: 10, text: [integer(String(maximum)), "0"], textGap: 7, textStyle: { color: "#62665D", fontSize: 8 }, inRange: { color: heatColors } },
    xAxis: { type: "category", data: Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0") + ":00"), axisLabel: { color: "#62665D", interval: 1, hideOverlap: true, fontSize: 9 }, axisLine: { lineStyle: { color: "#E3E5DF" } }, axisTick: { show: false } },
    yAxis: { type: "category", data: dayNames, inverse: true, axisLabel: { color: "#62665D" }, axisTick: { show: false } },
    series: [{ type: "heatmap", data: plotted.map(({ row, value }) => [row.hour, row.day_of_week - 1, value]), progressive: 0, itemStyle: { borderColor: "#FFFFFF", borderWidth: 3, borderRadius: 3 }, emphasis: { itemStyle: { borderColor: "#C2410C", borderWidth: 1, borderRadius: 3 } } }],
  };
  return <><EChart option={option} label="Complete Monday to Sunday by 24-hour transaction count heatmap" className={styles.heatmap} /><p className={styles.footnote}>Skala 0–{integer(String(maximum))} transaksi. Grid API mencakup seluruh 168 kombinasi hari dan jam; nilai nol adalah catatan valid.</p></>;
}

function HourlyDistribution({ data }: { data: OperationsData }) {
  if (!data.hourly.length) return <div className={styles.state}>Distribusi transaksi per jam belum tersedia.</div>;
  const values = data.hourly.map((row) => coordinate(row.transactions, true));
  if (values.some((value) => value === null)) return <div className={styles.state}>Jumlah transaksi per jam berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 16, bottom: 46, left: 62, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, valueFormatter: (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? integer(String(value)) : "N/A" },
    xAxis: { type: "category", data: data.hourly.map((row) => String(row.hour).padStart(2, "0") + ":00"), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 2 } },
    yAxis: { type: "value", min: 0, name: "Transactions", nameLocation: "middle", nameGap: 44, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ type: "bar", name: "Transactions", data: values, barMaxWidth: 28, itemStyle: { color: "#F97316", borderRadius: [4, 4, 0, 0] } }],
  };
  return <EChart option={option} label="Transaction counts for each hour from midnight through 23:00" className={styles.chart} />;
}

function DailyDistribution({ data }: { data: OperationsData }) {
  if (!data.weekdays.length) return <div className={styles.state}>Distribusi harian belum tersedia untuk rentang kalender ini.</div>;
  const values = data.weekdays.map((row) => row.average_daily_transactions === null ? null : coordinate(row.average_daily_transactions, false));
  if (values.some((value) => value === null)) return <div className={styles.state}>Rata-rata transaksi per hari kalender belum tersedia.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 18, bottom: 46, left: 62, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const row = data.weekdays[index];
      return row ? row.day_name + "<br/>Rata-rata per hari kalender: " + ratio(row.average_daily_transactions) + "<br/>Total " + integer(row.transactions) + " selama " + integer(row.calendar_days) + " hari" : "Data tidak tersedia";
    } },
    xAxis: { type: "category", data: data.weekdays.map((row) => row.day_name.slice(0, 3)), axisTick: { show: false }, axisLabel: { color: "#62665D" } },
    yAxis: { type: "value", min: 0, name: "Avg transactions / day", nameLocation: "middle", nameGap: 48, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ type: "bar", name: "Average transactions per calendar day", data: values, barMaxWidth: 28, itemStyle: { color: "#FB923C", borderRadius: [4, 4, 0, 0] } }],
  };
  return <EChart option={option} label="Average transactions per calendar day by weekday, Monday to Sunday" className={styles.chart} />;
}

function WeekdayWeekend({ data }: { data: OperationsData }) {
  if (!data.weekdayWeekend.length) return <div className={styles.state}>Perbandingan hari kerja dan akhir pekan belum tersedia.</div>;
  const values = data.weekdayWeekend.map((row) => row.average_daily_transactions === null ? null : coordinate(row.average_daily_transactions, false));
  if (values.some((value) => value === null)) return <div className={styles.state}>Rata-rata transaksi per hari kalender belum tersedia.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 66, bottom: 52, left: 84, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const row = data.weekdayWeekend[index];
      return row ? row.day_type + "<br/>Rata-rata per hari kalender: " + ratio(row.average_daily_transactions) + "<br/>Total " + integer(row.transactions) + " selama " + integer(row.calendar_days) + " hari" : "Data tidak tersedia";
    } },
    xAxis: { type: "value", min: 0, name: "Avg transactions / day", nameLocation: "middle", nameGap: 29, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: data.weekdayWeekend.map((row) => row.day_type), axisTick: { show: false }, axisLabel: { color: "#62665D" } },
    series: [{ type: "bar", name: "Transactions per calendar day", data: values.map((value, index) => ({ value, itemStyle: { color: data.weekdayWeekend[index].day_type === "Weekday" ? "#F97316" : "#FDBA74", borderRadius: [0, 4, 4, 0] } })), barMaxWidth: 28, label: { show: true, position: "right", distance: 5, color: "#62665D", formatter: (point: unknown) => typeof point === "object" && point !== null && "value" in point && typeof point.value === "number" ? point.value.toFixed(2) : "N/A" } }],
  };
  return <><EChart option={option} label="Calendar-day normalized transaction averages for weekdays and weekends" className={styles.chart} /><p className={styles.footnote}>Penyebut mencakup seluruh hari kalender dalam kelompok, termasuk hari tanpa transaksi.</p></>;
}

function TimePeriodRevenue({ data }: { data: OperationsData }) {
  if (!data.timePeriods.length || data.metrics.transactions === "0") return <div className={styles.state}>Revenue belum tersedia pada filter ini.</div>;
  const values = data.timePeriods.map((row) => coordinate(row.revenue, false));
  if (values.some((value) => value === null)) return <div className={styles.state}>Nilai revenue per periode berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 100, bottom: 52, left: 86, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const row = data.timePeriods[index];
      return row ? row.time_period + "<br/>Revenue: " + money(row.revenue) + "<br/>Porsi dari revenue filter: " + (row.contribution_percent === null ? "N/A" : row.contribution_percent + "%") : "Data tidak tersedia";
    } },
    xAxis: { type: "value", min: 0, name: "Revenue (USD)", nameLocation: "middle", nameGap: 29, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D", formatter: (value: unknown) => typeof value === "number" && Number.isFinite(value) ? "$" + Math.round(value / 1000) + "k" : "" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    yAxis: { type: "category", inverse: true, data: data.timePeriods.map((row) => row.time_period), axisTick: { show: false }, axisLabel: { color: "#62665D" } },
    series: [{ type: "bar", name: "Revenue", data: values.map((value, index) => ({ value, itemStyle: { color: timePeriodColors[data.timePeriods[index].time_period], borderRadius: [0, 4, 4, 0] } })), barMaxWidth: 25, label: { show: true, position: "right", distance: 5, color: "#62665D", formatter: (point: unknown) => typeof point === "object" && point !== null && "value" in point && typeof point.value === "number" ? money(point.value.toFixed(2)) : "N/A" } }],
  };
  return <><EChart option={option} label="Revenue by Morning, Afternoon, Evening, and Other time period" className={styles.chart} /><div className={styles.periodLegend}>{data.timePeriods.map((row) => <div key={row.time_period}><i style={{ background: timePeriodColors[row.time_period] }} /><span>{row.time_period}</span><strong>{row.contribution_percent === null ? "N/A" : ratio(row.contribution_percent) + "%"}</strong></div>)}</div><p className={styles.footnote}>Other mencakup waktu transaksi di luar rentang awal PRD. Waktu transaksi tidak menunjukkan jadwal resmi operasional cabang.</p></>;
}

function ProductDemandByHour({ data, rankingLimit, onRankingLimitChange }: { data: OperationsData; rankingLimit: number; onRankingLimitChange: (value: number) => void }) {
  const [hiddenProductIds, setHiddenProductIds] = useState<Set<string>>(() => new Set());
  if (!data.productsByHour.length) return <div className={styles.state}>Belum ada permintaan produk per jam pada filter ini.</div>;
  const products = [...new Map(data.productsByHour.map((row) => [row.product_id, row.product_detail])).entries()];
  const hours = [...new Set(data.productsByHour.map((row) => row.hour))].sort((a, b) => a - b);
  const byProductHour = new Map(data.productsByHour.map((row) => [row.product_id + ":" + row.hour, row]));
  const values = data.productsByHour.map((row) => coordinate(row.quantity, true));
  if (values.some((value) => value === null)) return <div className={styles.state}>Jumlah unit produk berada di luar rentang chart yang aman.</div>;
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 12, right: 16, bottom: 38, left: 58, containLabel: true },
    tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" }, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const points = Array.isArray(raw) ? raw : [raw];
      const rows = points.flatMap((point) => {
        if (typeof point !== "object" || point === null || !("seriesIndex" in point) || typeof point.seriesIndex !== "number" || !("dataIndex" in point) || typeof point.dataIndex !== "number") return [];
        const product = products[point.seriesIndex];
        if (product && hiddenProductIds.has(product[0])) return [];
        const hour = hours[point.dataIndex];
        const row = product && hour !== undefined ? byProductHour.get(product[0] + ":" + hour) : undefined;
        return product && row ? [escapeHtml(product[1]) + ": " + integer(row.quantity) + " unit"] : [];
      });
      const first = points[0];
      const axis = typeof first === "object" && first !== null && "axisValueLabel" in first ? escapeHtml(String(first.axisValueLabel)) : "Jam";
      return [axis, ...rows].join("<br/>");
    } },
    xAxis: { type: "category", data: hours.map((hour) => String(hour).padStart(2, "0") + ":00"), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 1, hideOverlap: true } },
    yAxis: { type: "value", min: 0, name: "Units", nameLocation: "middle", nameGap: 40, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: products.map(([id, name]) => ({ name, type: "bar" as const, stack: "hourly-product-units", barMaxWidth: 30, itemStyle: { color: productColor(id), borderRadius: [2, 2, 0, 0] }, data: hiddenProductIds.has(id) ? hours.map(() => null) : hours.map((hour) => { const row = byProductHour.get(id + ":" + hour); return row ? coordinate(row.quantity, true) : null; }) })),
  };
  return <><div className={styles.rankControl}><label htmlFor="operations-ranking-limit">Produk teratas berdasarkan revenue terfilter</label><select id="operations-ranking-limit" value={rankingLimit} onChange={(event) => onRankingLimitChange(Number(event.target.value))}><option value={10}>10 produk</option><option value={20}>20 produk</option><option value={50}>50 produk</option><option value={100}>100 produk</option></select></div><EChart option={option} label={"Hourly units for the server-ranked top " + products.length + " products"} className={styles.productChart} /><div className={styles.productLegend} aria-label="Product series visibility">{products.map(([id, name]) => <button type="button" key={id} aria-pressed={!hiddenProductIds.has(id)} title={name} onClick={() => setHiddenProductIds((hidden) => { const next = new Set(hidden); if (next.has(id)) next.delete(id); else next.add(id); return next; })} className={styles.productLegendItem} style={{ "--product-color": productColor(id) } as CSSProperties}><i aria-hidden="true" /><span>{name}</span></button>)}</div><p className={styles.footnote}>API memilih produk teratas sesuai filter aktif. Pasangan produk/jam yang tidak tersedia tetap kosong, bukan nol buatan.</p></>;
}

function CategoryDemandByDay({ data }: { data: OperationsData }) {
  if (!data.categoryByDay.length) return <div className={styles.state}>Belum ada data permintaan kategori per hari kerja pada filter ini.</div>;
  const categories = [...new Set(data.categoryByDay.map((row) => row.product_category))].sort((a, b) => a.localeCompare(b));
  const plotted = data.categoryByDay.map((row) => ({ row, value: coordinate(row.quantity, true) }));
  if (plotted.some((item) => item.value === null)) return <div className={styles.state}>Jumlah unit kategori berada di luar rentang chart yang aman.</div>;
  const maximum = Math.max(...plotted.map((item) => item.value || 0));
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 22, right: 12, bottom: 12, left: 0, containLabel: true },
    tooltip: { position: "top", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const row = plotted[index]?.row;
      return row ? escapeHtml(row.product_category) + "<br/>" + row.day_name + "<br/>Units: " + integer(row.quantity) : "Data tidak tersedia";
    } },
    visualMap: { show: false, type: "continuous", min: 0, max: maximum > 0 ? maximum : 1, left: "center", bottom: 2, orient: "horizontal", itemWidth: 210, itemHeight: 10, text: [integer(String(maximum)), "0"], textGap: 7, textStyle: { color: "#62665D", fontSize: 8 }, inRange: { color: heatColors } },
    xAxis: { type: "category", data: dayAbbreviations, axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 0, fontSize: 9 } },
    yAxis: { type: "category", data: categories, inverse: true, axisTick: { show: false }, axisLabel: { color: "#62665D", width: 116, overflow: "break", fontSize: 9 } },
    series: [{ type: "heatmap", data: plotted.map(({ row, value }) => [row.day_of_week - 1, categories.indexOf(row.product_category), value]), progressive: 0, itemStyle: { borderColor: "#FFFFFF", borderWidth: 3, borderRadius: 3 }, emphasis: { itemStyle: { borderColor: "#C2410C", borderWidth: 1, borderRadius: 3 } } }],
  };
  const chartMinHeight = Math.max(320, categories.length * 32 + 72);
  return <><div className={styles.categoryHeatmapWrap} style={{ "--category-chart-min-height": chartMinHeight + "px" } as CSSProperties}><EChart option={option} label="Observed category and weekday unit demand heatmap" className={styles.categoryHeatmap} /></div><p className={`${styles.footnote} ${styles.categoryHeatmapFootnote}`}>Skala 0–{integer(String(maximum))} unit. Hanya pasangan kategori dan hari yang dikirim API ditampilkan; pasangan yang tidak ada tetap kosong.</p></>;
}

function StoreSelector({ stores, selectedId, onSelect }: { stores: Array<[string, string]>; selectedId: string; onSelect: (value: string) => void }) {
  return <div className={styles.storeSelector} role="group" aria-label="Pilih cabang untuk pola jam puncak">{stores.map(([id, name]) => <button type="button" key={id} aria-pressed={selectedId === id} onClick={() => onSelect(id)}>{name}</button>)}</div>;
}

function StorePeakHours({ data, selectedId }: { data: OperationsData; selectedId: string }) {
  if (!data.storePeakHours.length) return <div className={styles.state}>Belum ada catatan transaksi per jam untuk cabang pada filter ini.</div>;
  const stores = [...new Map(data.storePeakHours.map((row) => [row.store_id, row.store_location] as [string, string])).entries()];
  const selectedStore = stores.find(([id]) => id === selectedId) ?? stores[0];
  if (!selectedStore) return <div className={styles.state}>Belum ada cabang yang bisa ditampilkan untuk filter ini.</div>;
  const rows = data.storePeakHours.filter((row) => row.store_id === selectedStore[0]);
  const observedHours = data.storePeakHours.map((row) => row.hour);
  const firstVisibleHour = Math.min(6, ...observedHours);
  const lastVisibleHour = Math.max(21, ...observedHours);
  const visibleHours = Array.from({ length: lastVisibleHour - firstVisibleHour + 1 }, (_, index) => firstVisibleHour + index);
  const byHour = new Map(rows.map((row) => [row.hour, row]));
  const plotted = data.storePeakHours.map((row) => coordinate(row.transactions, true));
  if (plotted.some((value) => value === null)) return <div className={styles.state}>Jumlah transaksi per jam berada di luar rentang chart yang aman.</div>;
  const sharedMaximum = Math.max(0, ...plotted.map((value) => value ?? 0));
  const option: EChartsOption = {
    textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" }, grid: { top: 14, right: 16, bottom: 36, left: 64, containLabel: true },
    tooltip: { trigger: "axis", confine: true, backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#FFFFFF" }, formatter: (raw: unknown) => {
      const point = Array.isArray(raw) ? raw[0] : raw;
      const index = typeof point === "object" && point !== null && "dataIndex" in point && typeof point.dataIndex === "number" ? point.dataIndex : -1;
      const hour = visibleHours[index];
      const row = hour === undefined ? undefined : byHour.get(hour);
      return row ? escapeHtml(selectedStore[1]) + " · " + String(row.hour).padStart(2, "0") + ":00–" + String(row.hour).padStart(2, "0") + ":59<br/>Transactions: " + integer(row.transactions) : "Data tidak tersedia";
    } },
    xAxis: { type: "category", data: visibleHours.map((hour) => String(hour).padStart(2, "0") + ":00"), axisTick: { show: false }, axisLabel: { color: "#62665D", interval: 2, hideOverlap: true } },
    yAxis: { type: "value", min: 0, max: sharedMaximum > 0 ? sharedMaximum : 1, name: "Transactions", nameLocation: "middle", nameGap: 42, nameTextStyle: { color: "#62665D", fontSize: 9 }, axisLabel: { color: "#62665D" }, splitLine: { lineStyle: { color: "#E8E9E5" } } },
    series: [{ name: selectedStore[1], type: "line", connectNulls: false, data: visibleHours.map((hour) => { const row = byHour.get(hour); return row ? coordinate(row.transactions, true) : null; }), showSymbol: true, symbolSize: 5, smooth: false, lineStyle: { color: "#F97316", width: 2.5 }, itemStyle: { color: "#F97316" }, areaStyle: { color: "rgba(249,115,22,0.13)" } }],
  };
  return <><EChart option={option} label={"Observed hourly transaction counts for " + selectedStore[1] + "; missing hours remain gaps"} className={styles.chart} /><p className={styles.footnote}>Jam tanpa catatan tetap menjadi celah. Waktu transaksi tidak menunjukkan jadwal resmi buka cabang.</p></>;
}

function Insights({ data }: { data: OperationsData }) {
  if (!data.demandBasedInsights.length) return <div className={styles.state}>Belum ada insight operasional untuk filter ini.</div>;
  return <div className={styles.insights}>{data.demandBasedInsights.map((text, index) => <article key={String(index) + text}><div className={styles.insightHeading}><Activity size={14} aria-hidden="true" /><span>Pola permintaan {String(index + 1).padStart(2, "0")}</span></div><p>{text}</p></article>)}<p className={styles.footnote}>Ringkasan ini menggambarkan pola historis, bukan rekomendasi pasti tentang staf, inventaris, biaya, atau sebab-akibat.</p></div>;
}

export function OperationsDashboard() {
  const searchParams = useSearchParams();
  const [rankingLimit, setRankingLimit] = useState(10);
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null);
  const search = canonicalFilterSearch(searchParams.toString());
  const requestParams = useMemo(() => { const params = new URLSearchParams(search); params.set("rankingLimit", String(rankingLimit)); return params.toString(); }, [search, rankingLimit]);
  const query = useQuery({
    queryKey: queryKeys.operations(search, rankingLimit),
    queryFn: ({ signal }) => fetchApiData("/api/v1/operations?" + requestParams, operationsResponseSchema, signal),
    staleTime: 30_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false, retry: shouldRetryApiRequest,
  });
  const data = query.data?.data;
  if (query.isPending) return <div className={styles.state} role="status" aria-live="polite">Memuat analitik operasional…</div>;
  if (query.isError || !data) return <section className={styles.error} role="alert"><h2>Operational data is unavailable</h2><p>Data analitik operasional belum dapat dimuat. {getSafeApiErrorMessage(query.error)}</p><button type="button" onClick={() => void query.refetch()}>Coba lagi</button></section>;

  const availableStores: Array<[string, string]> = [...new Map(data.storePeakHours.map((row) => [row.store_id, row.store_location] as [string, string])).entries()];
  const activeStoreId = availableStores.some(([id]) => id === selectedStoreId) ? selectedStoreId! : availableStores[0]?.[0] ?? "";
  return <main className={styles.page}>
    <PeakMetrics data={data} />
    <div className={styles.grid}>
      <Panel title="Demand by weekday and hour" description="Jumlah transaksi untuk Senin sampai Minggu dan seluruh 24 jam, berdasarkan grid lengkap dari API." className={styles.span12}><DayHourHeatmap data={data} /></Panel>
      <Panel title="Hourly transaction distribution" description="Jumlah transaksi tercatat pada setiap jam dari 00:00 hingga 23:59." className={styles.span7}><HourlyDistribution data={data} /></Panel>
      <Panel title="Daily transaction distribution" description="Rata-rata transaksi per kemunculan hari kalender, termasuk tanggal tanpa aktivitas." className={styles.span5}><DailyDistribution data={data} /></Panel>
      <Panel title="Weekday versus weekend" description="Rata-rata memakai jumlah hari kalender yang sesuai; penyebut tersedia di tooltip." className={styles.span6}><WeekdayWeekend data={data} /></Panel>
      <Panel title="Revenue by time period" description="Porsi revenue dihitung server dari seluruh konteks filter aktif." className={styles.span6}><TimePeriodRevenue data={data} /></Panel>
      <Panel title="Product demand by hour" description="Produk diurutkan API berdasarkan revenue; chart menampilkan jumlah unit per jam." className={styles.span6}><ProductDemandByHour data={data} rankingLimit={rankingLimit} onRankingLimitChange={setRankingLimit} /></Panel>
      <Panel title="Category demand by weekday" description="Jumlah unit berdasarkan kategori dan hari; kategori mengikuti data yang tersedia." className={`${styles.span6} ${styles.categoryDemandPanel}`}><CategoryDemandByDay data={data} /></Panel>
      <Panel title="Peak-hour pattern by store" description="Jumlah transaksi per jam untuk cabang yang dipilih." className={styles.span12} action={availableStores.length ? <StoreSelector stores={availableStores} selectedId={activeStoreId} onSelect={setSelectedStoreId} /> : undefined}><StorePeakHours data={data} selectedId={activeStoreId} /></Panel>
      <Panel title="Operational insights" description="Ringkasan yang disediakan server sesuai filter aktif." className={styles.span12}><Insights data={data} /></Panel>
    </div>
  </main>;
}
