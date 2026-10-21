import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend } from "recharts";
import { formatMoney, type Currency } from "@/lib/core/money";
import { monthLabel } from "@/lib/core/dates";
import { CHART_COLORS } from "./charts";

const axis = { tick: { fill: "var(--faint)", fontSize: 11 }, axisLine: false, tickLine: false } as const;
const compact = (v: number, c: Currency) => formatMoney(v, c, { compact: true }).replace(/\.00/, "");
function Tip({ active, payload, label, currency, nameMap }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
      <p className="font-medium mb-1">{typeof label === "string" && /^\d{4}-\d{2}$/.test(label) ? monthLabel(label, "long") : label}</p>
      {payload.map((p: any) => <p key={p.dataKey ?? p.name} className="flex items-center gap-2 tabular-nums"><span className="inline-block size-2 rounded-sm" style={{ background: p.color ?? p.fill }} />{nameMap?.[p.dataKey] ?? p.name}: {formatMoney(p.value, currency)}</p>)}
    </div>
  );
}
export function NetWorth({ data, currency, height = 220 }: { data: Array<{ month: string; netMinor: number; assetsMinor: number; liabilitiesMinor: number }>; currency: Currency; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs><linearGradient id="nw" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.35} /><stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="2 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={(m) => monthLabel(m)} interval="preserveStartEnd" />
        <YAxis {...axis} width={56} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={{ netMinor: "Net worth", assetsMinor: "Assets", liabilitiesMinor: "Liabilities" }} />} />
        <Area type="monotone" dataKey="netMinor" stroke="var(--chart-1)" strokeWidth={2} fill="url(#nw)" isAnimationActive={false} />
        <Line type="monotone" dataKey="assetsMinor" stroke="var(--chart-2)" strokeWidth={1} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
export function Cashflow({ data, currency, height = 220 }: { data: Array<{ month: string; incomeMinor: number; expenseMinor: number }>; currency: Currency; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="2 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={(m) => monthLabel(m)} interval="preserveStartEnd" />
        <YAxis {...axis} width={56} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={{ incomeMinor: "Income", expenseMinor: "Spending" }} />} cursor={{ fill: "var(--track)" }} />
        <Bar dataKey="incomeMinor" fill="var(--income)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
        <Bar dataKey="expenseMinor" fill="var(--expense)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
export function Donut({ data, currency, height = 220, centerLabel }: { data: Array<{ name: string; totalMinor: number; color?: string | null }>; currency: Currency; height?: number; centerLabel?: string }) {
  const total = data.reduce((s, d) => s + d.totalMinor, 0);
  return (
    <div className="relative">
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Pie data={data} dataKey="totalMinor" nameKey="name" innerRadius="62%" outerRadius="90%" paddingAngle={1.5} stroke="var(--surface)" isAnimationActive={false}>
            {data.map((d, i) => <Cell key={d.name} fill={d.color ?? CHART_COLORS[i % CHART_COLORS.length]} />)}
          </Pie>
          <Tooltip content={<Tip currency={currency} />} />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
        <div><p className="text-xs text-muted">{centerLabel ?? "Total"}</p><p className="font-display text-lg font-semibold tabular-nums">{formatMoney(total, currency, { compact: true })}</p></div>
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
        <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="2 4" />
        <XAxis dataKey="month" {...axis} tickFormatter={(m) => monthLabel(m)} />
        <YAxis {...axis} width={56} tickFormatter={(v) => compact(v, currency)} />
        <Tooltip content={<Tip currency={currency} nameMap={nameMap} />} cursor={{ fill: "var(--track)" }} />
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
