import type { EChartsOption } from "echarts";

const palette = ["#f47748", "#547d79", "#a87b4e", "#657aab", "#8f668e", "#687d46"];
const axisLabel = { color: "#62665d", fontSize: 10, fontFamily: "Geist, sans-serif" };
const grid = { top: 22, right: 16, bottom: 28, left: 44, containLabel: true };
const common = {
  animationDuration: 280,
  textStyle: { fontFamily: "Geist, sans-serif", color: "#252621" },
  tooltip: {
    trigger: "axis" as const,
    backgroundColor: "#252621",
    borderWidth: 0,
    textStyle: { color: "#ffffff", fontSize: 12 },
    axisPointer: { type: "shadow" as const, shadowStyle: { color: "rgba(244,119,72,0.08)" } },
  },
};

const option = (value: EChartsOption): EChartsOption => ({ ...common, ...value });

export const chartRecipes: Array<{ title: string; recipe: string; description: string; option: EChartsOption; label: string }> = [
  {
    title: "Rounded column bars", recipe: "V02 · Magnitude",
    description: "Zero baseline, chronological categories, one deliberate orange series.",
    label: "Illustrative vertical bar chart with five sample days and synthetic revenue values.",
    option: option({ grid, xAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu", "Fri"], axisTick: { show: false }, axisLine: { lineStyle: { color: "#e3e5df" } }, axisLabel }, yAxis: { type: "value", min: 0, splitLine: { lineStyle: { color: "#e8e9e5" } }, axisLabel: { ...axisLabel, formatter: "{value}k" } }, series: [{ type: "bar", data: [6.8, 8.1, 7.4, 9.2, 8.7], barWidth: 25, itemStyle: { color: "#f47748", borderRadius: [5, 5, 0, 0] } }] }),
  },
  {
    title: "Horizontal ranking", recipe: "V05 · Comparison",
    description: "Long labels stay readable and share one honest scale.",
    label: "Illustrative horizontal ranking chart of three synthetic products.",
    option: option({ grid: { ...grid, left: 102, right: 26 }, xAxis: { type: "value", min: 0, splitLine: { lineStyle: { color: "#e8e9e5" } }, axisLabel: { ...axisLabel, formatter: "{value}k" } }, yAxis: { type: "category", data: ["Citrus cold brew", "House blend", "Maple oat latte"], axisTick: { show: false }, axisLine: { show: false }, axisLabel }, series: [{ type: "bar", data: [5.3, 4.7, 3.9], barWidth: 17, itemStyle: { color: "#f47748", borderRadius: [0, 5, 5, 0] } }] }),
  },
  {
    title: "Area trend", recipe: "V03 · Time series",
    description: "Subtle fill, unsmoothed line, and no invented interpolation.",
    label: "Illustrative area chart of five synthetic weekly values.",
    option: option({ grid, xAxis: { type: "category", boundaryGap: false, data: ["W01", "W02", "W03", "W04", "W05"], axisLabel, axisLine: { lineStyle: { color: "#e3e5df" } } }, yAxis: { type: "value", min: 0, axisLabel: { ...axisLabel, formatter: "{value}k" }, splitLine: { lineStyle: { color: "#e8e9e5" } } }, series: [{ type: "line", data: [7.8, 8.4, 7.9, 9.8, 10.1], smooth: false, symbol: "circle", symbolSize: 5, lineStyle: { color: "#f47748", width: 2.5 }, itemStyle: { color: "#f47748" }, areaStyle: { color: "rgba(244,119,72,0.13)" } }] }),
  },
  {
    title: "Line series", recipe: "V03 · Ordered trend",
    description: "Discrete weekly values remain discrete; no smoothed peaks.",
    label: "Illustrative line chart with two synthetic sample series.",
    option: option({ grid, legend: { bottom: 0, textStyle: axisLabel, itemWidth: 10, itemHeight: 8 }, xAxis: { type: "category", data: ["W01", "W02", "W03", "W04", "W05"], axisLabel, axisTick: { show: false } }, yAxis: { type: "value", axisLabel, splitLine: { lineStyle: { color: "#e8e9e5" } } }, series: [{ name: "Sample A", type: "line", data: [22, 28, 25, 34, 31], smooth: false, symbolSize: 5, lineStyle: { color: palette[0], width: 2 } }, { name: "Sample B", type: "line", data: [18, 20, 24, 23, 29], smooth: false, symbolSize: 5, lineStyle: { color: palette[1], width: 2 } }] }),
  },
  {
    title: "Donut contribution", recipe: "V06 · Parts of whole",
    description: "Category colors are distinct and the fixture denominator is explicit.",
    label: "Illustrative donut chart of three synthetic categories.",
    option: option({ tooltip: { trigger: "item", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" }, formatter: "{b}<br/>{c} sample units ({d}%)" }, legend: { bottom: 0, textStyle: axisLabel, itemWidth: 10, itemHeight: 8 }, series: [{ type: "pie", radius: ["52%", "72%"], center: ["50%", "44%"], avoidLabelOverlap: true, itemStyle: { borderColor: "#ffffff", borderWidth: 3 }, label: { show: false }, emphasis: { scale: false }, data: [{ name: "Coffee", value: 41, itemStyle: { color: palette[0] } }, { name: "Tea", value: 27, itemStyle: { color: palette[1] } }, { name: "Bakery", value: 18, itemStyle: { color: palette[2] } }] }] }),
  },
  {
    title: "Diverging comparison", recipe: "V04 · Signed change",
    description: "The zero line separates positive and negative sample changes.",
    label: "Illustrative diverging bar chart with positive and negative synthetic changes.",
    option: option({ grid, xAxis: { type: "value", min: -20, max: 20, axisLabel: { ...axisLabel, formatter: "{value}%" }, splitLine: { lineStyle: { color: "#e8e9e5" } }, axisLine: { lineStyle: { color: "#b9bdb5" } } }, yAxis: { type: "category", data: ["Sample C", "Sample B", "Sample A"], axisLabel, axisTick: { show: false } }, series: [{ type: "bar", data: [{ value: -8, itemStyle: { color: "#b33e35", borderRadius: [4, 0, 0, 4] } }, { value: 4, itemStyle: { color: "#26794f", borderRadius: [0, 4, 4, 0] } }, { value: 13, itemStyle: { color: "#26794f", borderRadius: [0, 4, 4, 0] } }], barWidth: 17, label: { show: true, position: "right", color: "#62665d", formatter: "{c}%" } }] }),
  },
  {
    title: "Stacked bars", recipe: "V08 · Composition",
    description: "Shared units and explicit series keep composition legible.",
    label: "Illustrative stacked bar chart with three sample segments across four days.",
    option: option({ grid, legend: { bottom: 0, textStyle: axisLabel }, xAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu"], axisLabel, axisTick: { show: false } }, yAxis: { type: "value", axisLabel, splitLine: { lineStyle: { color: "#e8e9e5" } } }, series: [{ name: "Sample A", type: "bar", stack: "total", data: [14, 18, 13, 20], itemStyle: { color: palette[0] } }, { name: "Sample B", type: "bar", stack: "total", data: [9, 12, 11, 13], itemStyle: { color: palette[1] } }, { name: "Sample C", type: "bar", stack: "total", data: [6, 7, 8, 5], itemStyle: { color: palette[2], borderRadius: [4, 4, 0, 0] } }] }),
  },
  {
    title: "Treemap", recipe: "V07 · Hierarchy",
    description: "Area expresses synthetic category volume; no hidden hierarchy is implied.",
    label: "Illustrative treemap with three synthetic groups.",
    option: option({ tooltip: { trigger: "item", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" }, formatter: "{b}<br/>Sample value: {c}" }, series: [{ type: "treemap", roam: false, nodeClick: false, breadcrumb: { show: false }, label: { show: true, color: "#252621", fontSize: 12, formatter: "{b}" }, upperLabel: { show: false }, itemStyle: { borderColor: "#ffffff", borderWidth: 3, gapWidth: 3 }, data: [{ name: "Coffee", value: 46, itemStyle: { color: "#f6c1a7" } }, { name: "Tea", value: 29, itemStyle: { color: "#b6cfca" } }, { name: "Bakery", value: 22, itemStyle: { color: "#ddd0bc" } }] }] }),
  },
  {
    title: "Pareto combination", recipe: "V09 · Rank + cumulative share",
    description: "Fixed synthetic demonstration values; no historical classification is shown.",
    label: "Illustrative Pareto chart with synthetic bars and cumulative percentage line.",
    option: option({ grid: { ...grid, right: 43 }, tooltip: { trigger: "axis", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" } }, legend: { bottom: 0, textStyle: axisLabel }, xAxis: { type: "category", data: ["A", "B", "C", "D", "E"], axisLabel, axisTick: { show: false } }, yAxis: [{ type: "value", min: 0, axisLabel: { ...axisLabel, formatter: "{value}u" }, splitLine: { lineStyle: { color: "#e8e9e5" } } }, { type: "value", min: 0, max: 100, axisLabel: { ...axisLabel, formatter: "{value}%" }, splitLine: { show: false } }], series: [{ name: "Sample units", type: "bar", data: [31, 23, 17, 12, 9], barWidth: 22, itemStyle: { color: "#f47748", borderRadius: [4, 4, 0, 0] } }, { name: "Illustrative cumulative", type: "line", yAxisIndex: 1, data: [34, 59, 78, 91, 100], smooth: false, symbolSize: 5, lineStyle: { color: "#547d79", width: 2 } }] }),
  },
  {
    title: "ABC classes", recipe: "V10 · Classification view",
    description: "Class proportions are a visual sample, not the project baseline.",
    label: "Illustrative proportional ABC class bars using synthetic shares.",
    option: option({ grid: { ...grid, left: 58, right: 14 }, xAxis: { type: "value", max: 100, axisLabel: { ...axisLabel, formatter: "{value}%" }, splitLine: { lineStyle: { color: "#e8e9e5" } } }, yAxis: { type: "category", data: ["Class A", "Class B", "Class C"], axisLabel, axisTick: { show: false } }, series: [{ type: "bar", data: [{ value: 61, itemStyle: { color: "#f47748", borderRadius: [0, 4, 4, 0] } }, { value: 25, itemStyle: { color: "#547d79", borderRadius: [0, 4, 4, 0] } }, { value: 14, itemStyle: { color: "#657aab", borderRadius: [0, 4, 4, 0] } }], barWidth: 18, label: { show: true, position: "right", color: "#62665d", formatter: "{c}%" } }] }),
  },
  {
    title: "Day × hour heatmap", recipe: "V11 · Coverage",
    description: "All 24 hours are represented; a valid zero remains distinct from missing data.",
    label: "Illustrative day by hour heatmap showing all seven days and 24 synthetic hourly cells per day.",
    option: option({ grid: { top: 8, right: 8, bottom: 44, left: 50 }, tooltip: { trigger: "item", position: "top", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" } }, xAxis: { type: "category", data: Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")), splitArea: { show: false }, axisLabel: { ...axisLabel, interval: 2 }, axisTick: { show: false } }, yAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], axisLabel, axisTick: { show: false } }, visualMap: { min: 0, max: 8, calculable: false, orient: "horizontal", left: "center", bottom: 0, itemWidth: 110, itemHeight: 8, textStyle: axisLabel, inRange: { color: ["#f5f5f3", "#ffd7c5", "#f47748", "#a54a29"] } }, series: [{ type: "heatmap", data: Array.from({ length: 168 }, (_, index) => { const day = Math.floor(index / 24); const hour = index % 24; const value = (day + hour) % 9 === 0 ? 0 : (day * 3 + hour * 2) % 9; return [hour, day, value]; }), itemStyle: { borderColor: "#ffffff", borderWidth: 2, borderRadius: 2 }, emphasis: { itemStyle: { borderColor: "#252621", borderWidth: 1 } } }] }),
  },
  {
    title: "Normalized demand & period mix", recipe: "V13 · Operations",
    description: "Aligned synthetic panels keep weekday/weekend daily averages separate from time-period revenue.",
    label: "Illustrative aligned charts comparing synthetic average daily weekday and weekend transactions and sample revenue by time period.",
    option: option({ grid: [{ left: 92, right: 18, top: 22, height: "28%" }, { left: 92, right: 18, top: "58%", height: "30%" }], tooltip: { trigger: "axis", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" } }, xAxis: [{ type: "value", gridIndex: 0, min: 0, axisLabel, splitLine: { lineStyle: { color: "#e8e9e5" } } }, { type: "value", gridIndex: 1, min: 0, axisLabel: { ...axisLabel, formatter: "${value}k" }, splitLine: { lineStyle: { color: "#e8e9e5" } } }], yAxis: [{ type: "category", gridIndex: 0, data: ["Weekday avg", "Weekend avg"], axisLabel, axisTick: { show: false } }, { type: "category", gridIndex: 1, data: ["Morning", "Afternoon", "Evening", "Other"], axisLabel, axisTick: { show: false } }], series: [{ type: "bar", xAxisIndex: 0, yAxisIndex: 0, data: [827, 816], barWidth: 12, itemStyle: { color: palette[1], borderRadius: [0, 4, 4, 0] } }, { type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: [38.8, 24.6, 6.1, 0.4], barWidth: 12, itemStyle: { color: palette[0], borderRadius: [0, 4, 4, 0] } }] }),
  },
  {
    title: "Multi-metric comparison", recipe: "V12 · Separate units",
    description: "Aligned panels avoid implying correlation from mismatched scales.",
    label: "Illustrative two-panel sample chart comparing revenue and transactions over five periods.",
    option: option({ grid: [{ left: 48, right: 14, top: 16, height: "29%" }, { left: 48, right: 14, top: "58%", height: "28%" }], tooltip: { trigger: "axis", backgroundColor: "#252621", borderWidth: 0, textStyle: { color: "#ffffff" } }, xAxis: [{ type: "category", gridIndex: 0, data: ["P1", "P2", "P3", "P4", "P5"], axisLabel: { show: false } }, { type: "category", gridIndex: 1, data: ["P1", "P2", "P3", "P4", "P5"], axisLabel }], yAxis: [{ type: "value", gridIndex: 0, axisLabel: { ...axisLabel, formatter: "{value}k" }, splitLine: { lineStyle: { color: "#e8e9e5" } } }, { type: "value", gridIndex: 1, axisLabel, splitLine: { lineStyle: { color: "#e8e9e5" } } }], series: [{ name: "Sample revenue", type: "line", xAxisIndex: 0, yAxisIndex: 0, data: [4.1, 4.8, 4.5, 5.6, 5.2], symbolSize: 4, lineStyle: { color: palette[0], width: 2 } }, { name: "Sample transactions", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: [14, 17, 16, 20, 19], barWidth: 16, itemStyle: { color: palette[1], borderRadius: [4, 4, 0, 0] } }] }),
  },
];
