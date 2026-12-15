"use client";

import { useState, type ReactNode } from "react";
import type { EChartsOption } from "echarts";
import EChart from "@/components/charts/EChart";
import { Card, Segment, Empty } from "./ui";

/** Validated categorical slots (light surface): blue, then orange. Fixed order, never cycled. */
export const SERIES = ["#257de0", "#f47230"] as const;
const TEXT_2 = "#475467";
const TEXT_3 = "#667085";
const GRID = "#eaecf0";

const axisBase = {
  axisLine: { lineStyle: { color: GRID } },
  axisTick: { show: false },
  axisLabel: { color: TEXT_3, fontSize: 11 },
  splitLine: { lineStyle: { color: GRID, width: 1 } },
};

const tooltipBase = {
  backgroundColor: "#fff",
  borderColor: "#e4e7ec",
  borderWidth: 1,
  padding: [8, 10],
  textStyle: { color: "#101828", fontSize: 12 },
  extraCssText: "box-shadow:0 8px 20px -6px rgba(16,24,40,.18);border-radius:8px;",
};

/** Columns over a time axis; one or two series (two get a legend). */
export function columnsOption(labels: string[], series: { name: string; data: number[] }[]): EChartsOption {
  return {
    grid: { left: 8, right: 8, top: series.length > 1 ? 34 : 12, bottom: 4, containLabel: true },
    legend: series.length > 1 ? { top: 0, left: 0, icon: "roundRect", itemWidth: 10, itemHeight: 10, textStyle: { color: TEXT_2, fontSize: 12 } } : undefined,
    tooltip: { ...tooltipBase, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(16,24,40,0.04)" } } },
    xAxis: { type: "category", data: labels, ...axisBase, splitLine: { show: false }, axisLabel: { ...axisBase.axisLabel, hideOverlap: true } },
    yAxis: { type: "value", minInterval: 1, ...axisBase, axisLine: { show: false } },
    series: series.map((s, i) => ({
      name: s.name,
      type: "bar",
      data: s.data,
      barMaxWidth: 24,
      barGap: "8%",
      itemStyle: { color: SERIES[i], borderRadius: [4, 4, 0, 0] },
      emphasis: { focus: "series" },
    })),
  };
}

/** One 2px line with ringed end markers. */
export function lineOption(labels: string[], name: string, data: number[]): EChartsOption {
  return {
    grid: { left: 8, right: 16, top: 12, bottom: 4, containLabel: true },
    tooltip: { ...tooltipBase, trigger: "axis", axisPointer: { type: "line", lineStyle: { color: "#98a2b3", width: 1 } } },
    xAxis: { type: "category", data: labels, boundaryGap: false, ...axisBase, splitLine: { show: false } },
    yAxis: { type: "value", minInterval: 1, ...axisBase, axisLine: { show: false } },
    series: [
      {
        name,
        type: "line",
        data,
        lineStyle: { width: 2, color: SERIES[0], cap: "round", join: "round" },
        itemStyle: { color: SERIES[0], borderColor: "#fff", borderWidth: 2 },
        symbol: "circle",
        symbolSize: 8,
        showSymbol: false,
        areaStyle: { color: "rgba(37,125,224,0.10)" },
        endLabel: { show: true, color: TEXT_2, fontSize: 11, formatter: "{c}" },
      },
    ],
  };
}

/** Horizontal bars, one series, value at the tip. */
export function barsOption(names: string[], values: number[]): EChartsOption {
  return {
    grid: { left: 8, right: 36, top: 4, bottom: 4, containLabel: true },
    tooltip: { ...tooltipBase, trigger: "item" },
    xAxis: { type: "value", show: false, minInterval: 1 },
    yAxis: { type: "category", data: names, inverse: true, ...axisBase, axisLine: { show: false }, axisLabel: { color: TEXT_2, fontSize: 12, width: 120, overflow: "truncate" } },
    series: [
      {
        type: "bar",
        data: values,
        barMaxWidth: 16,
        itemStyle: { color: SERIES[0], borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: "right", color: TEXT_2, fontSize: 12 },
      },
    ],
  };
}

/**
 * A chart in a card with a Chart / Table switch: the table is the accessible
 * view and carries every value the chart shows.
 */
export function ChartCard({
  title,
  description,
  option,
  table,
  empty,
  height = 260,
  actions,
}: {
  title: string;
  description?: ReactNode;
  option: EChartsOption;
  table: { columns: string[]; rows: (string | number)[][] };
  empty?: boolean;
  height?: number;
  actions?: ReactNode;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <Card
      title={title}
      description={description}
      actions={
        <>
          {actions}
          <Segment
            label={`${title} view`}
            value={view}
            onChange={setView}
            options={[
              { key: "chart", label: "Chart" },
              { key: "table", label: "Table" },
            ]}
          />
        </>
      }
    >
      {empty ? (
        <Empty title="No data for this period" />
      ) : view === "chart" ? (
        <div role="img" aria-label={`${title}. Switch to the table view for the values.`}>
          <EChart option={option} height={height} />
        </div>
      ) : (
        <div className="paTableWrap" style={{ maxHeight: height, overflowY: "auto" }}>
          <table className="paTable">
            <thead>
              <tr>
                {table.columns.map((c, i) => (
                  <th key={c} className={i > 0 ? "r" : undefined}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j} className={j > 0 ? "r" : undefined}>
                      {typeof v === "number" ? v.toLocaleString("en-IN") : v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
