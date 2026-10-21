import { lazy, Suspense, type ReactNode } from "react";
import { formatMoney, type Currency } from "@/lib/core/money";
import { monthLabel } from "@/lib/core/dates";
import { Spinner } from "@/components/ui/primitives";

const load = () => import("./charts-impl");
const Impl = {
  NetWorth: lazy(() => load().then((m) => ({ default: m.NetWorth }))),
  Cashflow: lazy(() => load().then((m) => ({ default: m.Cashflow }))),
  Donut: lazy(() => load().then((m) => ({ default: m.Donut }))),
  Stacked: lazy(() => load().then((m) => ({ default: m.Stacked }))),
  Spark: lazy(() => load().then((m) => ({ default: m.Spark }))),
};
function Lazy({ children, height = 220 }: { children: ReactNode; height?: number }) {
  return <Suspense fallback={<div style={{ height }}><Spinner label="" /></div>}>{children}</Suspense>;
}
export const CHART_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)", "var(--chart-7)", "var(--chart-8)"];
export type SeriesPoint = Record<string, number | string>;
export function NetWorthChart(props: { data: Array<{ month: string; netMinor: number; assetsMinor: number; liabilitiesMinor: number }>; currency: Currency; height?: number }) {
  return <Lazy height={props.height}><Impl.NetWorth {...props} /></Lazy>;
}
export function CashflowChart(props: { data: Array<{ month: string; incomeMinor: number; expenseMinor: number }>; currency: Currency; height?: number }) {
  return <Lazy height={props.height}><Impl.Cashflow {...props} /></Lazy>;
}
export function CategoryDonut(props: { data: Array<{ name: string; totalMinor: number; color?: string | null }>; currency: Currency; height?: number; centerLabel?: string }) {
  return <Lazy height={props.height}><Impl.Donut {...props} /></Lazy>;
}
export function StackedCategoryChart(props: { months: string[]; categories: Array<{ id: string; name: string; color?: string | null }>; series: SeriesPoint[]; currency: Currency; height?: number }) {
  return <Lazy height={props.height}><Impl.Stacked {...props} /></Lazy>;
}
export function Sparkline(props: { data: Array<{ month: string; balanceMinor: number }>; currency: Currency; height?: number; tone?: "accent" | "expense" | "income" }) {
  return <Lazy height={props.height ?? 48}><Impl.Spark {...props} /></Lazy>;
}
export function AllocationBar({ data, currency }: { data: Array<{ type: string; valueMinor: number; pct: number }>; currency: Currency }) {
  const total = data.reduce((s, d) => s + d.valueMinor, 0);
  if (!total) return null;
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-track">
        {data.map((d, i) => <div key={d.type} style={{ width: `${(d.valueMinor / total) * 100}%`, background: CHART_COLORS[i % CHART_COLORS.length] }} title={`${d.type}: ${formatMoney(d.valueMinor, currency)}`} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {data.map((d, i) => <li key={d.type} className="flex items-center gap-1.5"><span className="inline-block size-2.5 rounded-sm" style={{ background: CHART_COLORS[i % CHART_COLORS.length] }} />{d.type.replace(/_/g, " ")} · {d.pct}%</li>)}
      </ul>
    </div>
  );
}
export { monthLabel };
