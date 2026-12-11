import { useId } from "react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMoney, type Currency } from "@/lib/core/money";
import { monthLabel } from "@/lib/core/dates";
import type { SchedulePeriodBar } from "@/lib/core/loans";
import { CHART_COLORS, type ProjectionChartPoint } from "./charts";

const axis = { tick: { fill: "var(--faint)", fontSize: 11 }, axisLine: false, tickLine: false } as const;
const compact = (v: number, c: Currency) => formatMoney(v, c, { compact: true }).replace(/\.00/, "");
const fmtXMonth = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? monthLabel(m) : m);

function Tip({ active, payload, label, currency, nameMap }: any) {
  if (!active || !payload?.length) return null;
  const seen = new Set<string>();
  const items = payload.filter((p: any) => {
    if (p.value === null || p.value === undefined) return false;
    const k = String(p.dataKey ?? p.name);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!items.length) return null;
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5 text-xs shadow-xl">
      <p className="font-semibold text-ink mb-1.5">{typeof label === "string" && /^\d{4}-\d{2}$/.test(label) ? monthLabel(label, "long") : label}</p>
      <div className="flex flex-col gap-1">
        {items.map((p: any) => (
          <p key={p.dataKey ?? p.name} className="flex items-center justify-between gap-4 tabular-nums">
            <span className="flex items-center gap-1.5 text-muted">
              <span className="inline-block size-2 rounded-sm shrink-0" style={{ background: p.color ?? p.stroke ?? p.fill }} />
              {nameMap?.[p.dataKey] ?? p.name}
            </span>
            <span className="font-medium text-ink">{formatMoney(p.value, currency)}</span>
          </p>
        ))}
      </div>
    </div>
  );
}

export function NetWorth({ data, currency, height = 230 }: { data: Array<{ month: string; netMinor: number; assetsMinor: number; liabilitiesMinor: number }>; currency: Currency; height?: number }) {
  const gradId = useId();
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={fmtXMonth} interval="preserveStartEnd" minTickGap={24} />
        <YAxis {...axis} width={58} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={{ netMinor: "Net worth", assetsMinor: "Assets", liabilitiesMinor: "Liabilities" }} />} />
        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} formatter={(v) => (({ netMinor: "Net worth", assetsMinor: "Assets", liabilitiesMinor: "Liabilities" } as Record<string, string>)[String(v)] ?? v)} />
        <Area type="monotone" dataKey="netMinor" stroke="var(--chart-1)" strokeWidth={2.2} fill={`url(#${gradId})`} isAnimationActive={false} />
        <Line type="monotone" dataKey="assetsMinor" stroke="var(--chart-2)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
        <Line type="monotone" dataKey="liabilitiesMinor" stroke="var(--expense)" strokeWidth={1.25} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function Cashflow({ data, currency, height = 215 }: { data: Array<{ month: string; incomeMinor: number; expenseMinor: number }>; currency: Currency; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }} barGap={3}>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={fmtXMonth} interval="preserveStartEnd" minTickGap={24} />
        <YAxis {...axis} width={58} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={{ incomeMinor: "Income", expenseMinor: "Spending" }} />} cursor={{ fill: "color-mix(in oklab, var(--track) 65%, transparent)" }} />
        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} formatter={(v) => (({ incomeMinor: "Income", expenseMinor: "Spending" } as Record<string, string>)[String(v)] ?? v)} />
        <Bar dataKey="incomeMinor" fill="var(--income)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
        <Bar dataKey="expenseMinor" fill="var(--expense)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function Donut({ data, currency, height = 200, centerLabel }: { data: Array<{ name: string; totalMinor: number; color?: string | null }>; currency: Currency; height?: number; centerLabel?: string }) {
  const total = data.reduce((s, d) => s + d.totalMinor, 0);
  return (
    <div className="relative">
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Pie data={data} dataKey="totalMinor" nameKey="name" innerRadius="64%" outerRadius="92%" paddingAngle={1.5} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}>
            {data.map((d, i) => <Cell key={d.name} fill={d.color ?? CHART_COLORS[i % CHART_COLORS.length]} />)}
          </Pie>
          <Tooltip content={<Tip currency={currency} />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-muted">{centerLabel ?? "Total"}</p>
          <p className="font-display text-lg font-semibold tabular-nums">{formatMoney(total, currency, { compact: true })}</p>
        </div>
      </div>
    </div>
  );
}

export function Stacked({ categories, series, currency, height = 240 }: { months: string[]; categories: Array<{ id: string; name: string; color?: string | null }>; series: Array<Record<string, number | string>>; currency: Currency; height?: number }) {
  const nameMap = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  nameMap.other = "Other";
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={fmtXMonth} />
        <YAxis {...axis} width={58} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={nameMap} />} cursor={{ fill: "color-mix(in oklab, var(--track) 65%, transparent)" }} />
        <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v) => nameMap[v] ?? v} />
        {categories.map((c, i) => <Bar key={c.id} dataKey={c.id} stackId="a" fill={c.color ?? CHART_COLORS[i % CHART_COLORS.length]} isAnimationActive={false} />)}
        <Bar dataKey="other" stackId="a" fill="var(--chart-8)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function Spark({ data, currency, height = 48, tone = "accent" }: { data: Array<{ month: string; balanceMinor: number }>; currency: Currency; height?: number; tone?: "accent" | "expense" | "income" }) {
  const color = tone === "expense" ? "var(--expense)" : tone === "income" ? "var(--income)" : "var(--chart-1)";
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 4, right: 2, left: 2, bottom: 2 }}>
        <Tooltip content={<Tip currency={currency} nameMap={{ balanceMinor: "Balance" }} />} />
        <Line type="monotone" dataKey="balanceMinor" stroke={color} strokeWidth={1.6} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function AccountProjection({
  data,
  currency,
  height = 240,
  tone = "accent",
  currentMonth,
  actualLabel = "Actual",
  projectedLabel = "Projected",
  benchmarkLabel,
  acceleratedLabel,
  referenceValue,
  referenceLabel,
}: {
  data: ProjectionChartPoint[];
  currency: Currency;
  height?: number;
  tone?: "accent" | "expense" | "income";
  currentMonth?: string;
  actualLabel?: string;
  projectedLabel?: string;
  benchmarkLabel?: string;
  acceleratedLabel?: string;
  referenceValue?: number | null;
  referenceLabel?: string;
}) {
  const gradId = useId();
  const color = tone === "expense" ? "var(--expense)" : tone === "income" ? "var(--income)" : "var(--chart-1)";
  const hasProjected = data.some((d) => d.projectedMinor !== null && d.projectedMinor !== undefined);
  const hasBenchmark = !!benchmarkLabel && data.some((d) => d.benchmarkMinor !== null && d.benchmarkMinor !== undefined);
  const hasAccelerated = !!acceleratedLabel && data.some((d) => d.acceleratedMinor !== null && d.acceleratedMinor !== undefined);

  const nameMap: Record<string, string> = {
    actualMinor: actualLabel,
    projectedMinor: projectedLabel,
    ...(benchmarkLabel ? { benchmarkMinor: benchmarkLabel } : {}),
    ...(acceleratedLabel ? { acceleratedMinor: acceleratedLabel } : {}),
  };

  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 14, right: 12, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.24} />
            <stop offset="100%" stopColor={color} stopOpacity={0.01} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={fmtXMonth} interval="preserveStartEnd" minTickGap={30} />
        <YAxis
          {...axis}
          width={60}
          domain={tone === "expense" ? [0, "auto"] : ["auto", "auto"]}
          padding={{ top: 14, bottom: 10 }}
          tickFormatter={(v) => compact(v, currency)}
        />
        <Tooltip content={<Tip currency={currency} nameMap={nameMap} />} />
        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6, lineHeight: "16px" }} formatter={(v) => nameMap[v] ?? v} />
        {currentMonth && data.some((d) => d.month === currentMonth) ? (
          <ReferenceLine x={currentMonth} stroke="var(--line-strong)" strokeDasharray="3 3" label={{ value: "Today", position: "insideTopLeft", fill: "var(--faint)", fontSize: 10 }} />
        ) : null}
        {referenceValue !== null && referenceValue !== undefined ? (
          <ReferenceLine y={referenceValue} stroke="var(--expense)" strokeDasharray="4 4" label={referenceLabel ? { value: referenceLabel, position: "insideTopRight", fill: "var(--expense)", fontSize: 10 } : undefined} />
        ) : null}
        <Area type="monotone" dataKey="actualMinor" stroke={color} strokeWidth={2.2} fill={`url(#${gradId})`} dot={false} connectNulls={false} isAnimationActive={false} />
        {hasProjected ? (
          <Line type="monotone" dataKey="projectedMinor" stroke={color} strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls={false} isAnimationActive={false} />
        ) : null}
        {hasBenchmark ? (
          <Line type="monotone" dataKey="benchmarkMinor" stroke="var(--faint)" strokeWidth={1.6} strokeDasharray="2 3" dot={false} connectNulls={false} isAnimationActive={false} />
        ) : null}
        {hasAccelerated ? (
          <Line type="monotone" dataKey="acceleratedMinor" stroke="var(--income)" strokeWidth={2.2} strokeDasharray="4 3" dot={false} connectNulls={false} isAnimationActive={false} />
        ) : null}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function LoanBreakdown({ data, currency, height = 220 }: { data: SchedulePeriodBar[]; currency: Currency; height?: number }) {
  const nameMap = { principalMinor: "Principal", interestMinor: "Interest" };
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey="period" {...axis} tickFormatter={fmtXMonth} interval="preserveStartEnd" minTickGap={22} />
        <YAxis {...axis} width={58} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={nameMap} />} cursor={{ fill: "color-mix(in oklab, var(--track) 65%, transparent)" }} />
        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 6 }} formatter={(v) => nameMap[v as keyof typeof nameMap] ?? v} />
        <Bar dataKey="principalMinor" stackId="emi" fill="var(--income)" isAnimationActive={false} />
        <Bar dataKey="interestMinor" stackId="emi" fill="var(--expense)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
