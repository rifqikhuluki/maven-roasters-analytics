"use client";

import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import type { EChartsOption, EChartsType } from "echarts";
import {
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  TreemapChart,
} from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  TreemapChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
]);

type EChartProps = {
  option: EChartsOption;
  label: string;
  className?: string;
};

export function EChart({ option, label, className }: EChartProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const initialOptionRef = useRef(option);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotion(preference.matches);
    updatePreference();
    preference.addEventListener("change", updatePreference);
    return () => preference.removeEventListener("change", updatePreference);
  }, []);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const chart = echarts.init(element, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    chart.setOption({ ...initialOptionRef.current, animation: !reducedMotion }, { notMerge: true, lazyUpdate: true });

    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);

    return () => {
      observer.disconnect();
      chart.dispose();
      if (chartRef.current === chart) chartRef.current = null;
    };
  }, [reducedMotion]);

  useEffect(() => {
    chartRef.current?.setOption({ ...option, animation: !reducedMotion }, { notMerge: true, lazyUpdate: true });
  }, [option, reducedMotion]);

  return (
    <div
      ref={elementRef}
      className={className}
      role="img"
      aria-label={label}
      tabIndex={0}
    />
  );
}
