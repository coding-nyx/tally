import { useMemo, useState } from "react";
import { ArrowRight, AlertTriangle, CornerDownRight, Trash2 } from "lucide-react";
import { formatMoney, type Currency } from "@/lib/core/money";
import { fmtDate } from "@/components/format";
import { Pill } from "@/components/ui/primitives";
import type { FlowGraphEdge, FlowGraphNode, MoneyFlowGraph, MoneyFlowLinkRole, ResolvedFlowLink } from "@/lib/core/flows";

const ROLE_META: Record<MoneyFlowLinkRole, { label: string; tone: "accent" | "neutral" | "income" | "warn" }> = {
  source: { label: "Source", tone: "accent" },
  hop: { label: "Hop", tone: "neutral" },
  destination: { label: "Destination", tone: "income" },
  return: { label: "Returned", tone: "income" },
};

export function TrailStepGraph({
  links,
  currency,
  onUnlink,
}: {
  links: ResolvedFlowLink[];
  currency: Currency;
  onUnlink?: (linkId: string) => void;
}) {
  if (!links.length) {
    return <p className="text-xs text-muted py-2">No transactions linked to this trail yet. Add a source or hop step.</p>;
  }

  // Group into a clean indented tree using parentLinkId (falls back to root if parent was removed)
  const byId = new Map(links.map((l) => [l.id, l]));
  const children = new Map<string | null, ResolvedFlowLink[]>();
  for (const l of links) {
    const pid = l.parentLinkId && byId.has(l.parentLinkId) ? l.parentLinkId : null;
    const arr = children.get(pid);
    if (arr) arr.push(l);
    else children.set(pid, [l]);
  }

  const ordered: Array<{ link: ResolvedFlowLink; depth: number }> = [];
  const visited = new Set<string>();
  const walk = (pid: string | null, depth: number) => {
    for (const l of children.get(pid) ?? []) {
      if (visited.has(l.id)) continue;
      visited.add(l.id);
      ordered.push({ link: l, depth });
      walk(l.id, Math.min(depth + 1, 4));
    }
  };
  walk(null, 0);
  // Catch any orphaned links just in case
  for (const l of links) if (!visited.has(l.id)) ordered.push({ link: l, depth: 0 });

  return (
    <ol className="flex flex-col gap-1.5">
      {ordered.map(({ link, depth }) => {
        const ev = link.event;
        const meta = ROLE_META[link.role];
        const routeText = ev
          ? ev.counterAccountName
            ? `${ev.accountName ?? "Account"} → ${ev.counterAccountName}`
            : ev.kind === "income" || ev.kind === "refund"
              ? `${ev.payeeName || ev.categoryName || "External"} → ${ev.accountName ?? "Account"}`
              : `${ev.accountName ?? "Account"} → ${ev.payeeName || ev.categoryName || "External"}`
          : "Missing transaction";

        return (
          <li
            key={link.id}
            style={{ marginLeft: depth > 0 ? `${depth * 1.15}rem` : undefined }}
            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${
              !ev || ev.reversed ? "border-expense/35 bg-expense/5" : "border-line bg-surface"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {depth > 0 ? <CornerDownRight className="size-3.5 text-faint shrink-0" /> : null}
              <Pill tone={meta.tone} className="shrink-0">{meta.label}</Pill>
              <div className="min-w-0 flex-1">
                <p className="font-medium truncate flex items-center gap-1.5">
                  <span className="truncate">{routeText}</span>
                  {ev?.reversed ? (
                    <Pill tone="warn" className="shrink-0">
                      <AlertTriangle className="size-3 mr-0.5" /> reversed
                    </Pill>
                  ) : null}
                </p>
                <p className="text-xs text-muted truncate">
                  {ev ? fmtDate(ev.date, true) : "—"}
                  {ev?.note ? ` · ${ev.note}` : ""}
                  {link.note ? ` · ${link.note}` : ""}
                  {link.allocatedMinor !== null && ev && link.allocatedMinor < ev.amountMinor
                    ? ` · partial of ${formatMoney(ev.amountMinor, currency, { compact: true })}`
                    : ""}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-semibold tabular-nums">{formatMoney(link.effectiveMinor, currency)}</span>
              {onUnlink ? (
                <button
                  type="button"
                  onClick={() => onUnlink(link.id)}
                  aria-label="Unlink step"
                  title="Unlink step from trail (keeps transaction)"
                  className="p-1 rounded text-faint hover:text-expense hover:bg-surface-2 transition-colors"
                >
                  <Trash2 className="size-3.5" />
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type PositionedNode = FlowGraphNode & { x: number; y: number; h: number };

const NODE_COLOR = (n: FlowGraphNode) => {
  if (n.color) return n.color;
  if (n.group === "source") return "var(--income)";
  if (n.group === "account") return "var(--accent)";
  if (n.nodeType === "investment") return "var(--chart-2)";
  if (n.nodeType === "loan") return "var(--chart-5)";
  return "var(--expense)";
};

export function MoneyFlowDiagram({
  graph,
  currency,
  onSelectEdge,
  onSelectNode,
}: {
  graph: MoneyFlowGraph;
  currency: Currency;
  onSelectEdge?: (edge: FlowGraphEdge) => void;
  onSelectNode?: (node: FlowGraphNode) => void;
}) {
  const [hoverEdgeId, setHoverEdgeId] = useState<string | null>(null);
  const [hoverNodeId, setHoverNodeId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const W = 820;
    const nodeW = 14;
    const padY = 16;
    const gap = 10;
    const maxNodesPerCol = 10;

    const sources = graph.nodes.filter((n) => n.group === "source").slice(0, maxNodesPerCol);
    const accounts = graph.nodes.filter((n) => n.group === "account").slice(0, maxNodesPerCol);
    const destinations = graph.nodes.filter((n) => n.group === "destination").slice(0, maxNodesPerCol);

    const visibleIds = new Set([...sources, ...accounts, ...destinations].map((n) => n.id));
    const visibleEdges = graph.edges.filter((e) => visibleIds.has(e.fromId) && visibleIds.has(e.toId));

    const maxColCount = Math.max(sources.length, accounts.length, destinations.length, 1);
    const H = Math.max(260, Math.min(540, maxColCount * 42 + padY * 2));

    const positionCol = (list: FlowGraphNode[], x: number): PositionedNode[] => {
      if (!list.length) return [];
      const totalVal = list.reduce((s, n) => s + Math.max(1, n.totalMinor), 0);
      const usableH = H - padY * 2 - gap * Math.max(0, list.length - 1);
      const rawHeights = list.map((n) => Math.max(14, (Math.max(1, n.totalMinor) / totalVal) * usableH));
      const sumH = rawHeights.reduce((s, h) => s + h, 0);
      const scale = sumH > usableH ? usableH / sumH : 1;
      let y = padY + Math.max(0, (usableH - sumH * scale) / 2);
      return list.map((n, i) => {
        const h = Math.max(10, rawHeights[i] * scale);
        const pos = { ...n, x, y, h };
        y += h + gap;
        return pos;
      });
    };

    const colX = { source: 155, account: W / 2 - nodeW / 2, destination: W - 155 - nodeW };
    const positioned = [
      ...positionCol(sources, colX.source),
      ...positionCol(accounts, colX.account),
      ...positionCol(destinations, colX.destination),
    ];
    const posMap = new Map(positioned.map((n) => [n.id, n]));

    // Track cumulative ribbon offsets per node side
    const outOffset = new Map<string, number>();
    const inOffset = new Map<string, number>();
    const outTotal = new Map<string, number>();
    const inTotal = new Map<string, number>();
    for (const e of visibleEdges) {
      outTotal.set(e.fromId, (outTotal.get(e.fromId) ?? 0) + e.amountMinor);
      inTotal.set(e.toId, (inTotal.get(e.toId) ?? 0) + e.amountMinor);
    }

    const ribbons = visibleEdges
      .map((e) => {
        const src = posMap.get(e.fromId);
        const dst = posMap.get(e.toId);
        if (!src || !dst) return null;
        const srcTot = Math.max(1, outTotal.get(e.fromId) ?? 1);
        const dstTot = Math.max(1, inTotal.get(e.toId) ?? 1);
        const srcH = Math.max(2, (e.amountMinor / srcTot) * src.h);
        const dstH = Math.max(2, (e.amountMinor / dstTot) * dst.h);
        const sy = src.y + (outOffset.get(e.fromId) ?? 0);
        const dy = dst.y + (inOffset.get(e.toId) ?? 0);
        outOffset.set(e.fromId, (outOffset.get(e.fromId) ?? 0) + srcH);
        inOffset.set(e.toId, (inOffset.get(e.toId) ?? 0) + dstH);

        const x0 = src.x + nodeW;
        const x1 = dst.x;
        const midX = (x0 + x1) / 2;
        const d = `M ${x0} ${sy} C ${midX} ${sy}, ${midX} ${dy}, ${x1} ${dy} L ${x1} ${dy + dstH} C ${midX} ${dy + dstH}, ${midX} ${sy + srcH}, ${x0} ${sy + srcH} Z`;
        return { edge: e, d, color: NODE_COLOR(src.group === "source" ? src : dst) };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return { W, H, nodeW, positioned, ribbons };
  }, [graph]);

  if (!layout.positioned.length || !layout.ribbons.length) {
    return <p className="text-sm text-muted py-10 text-center">No flows recorded in this period.</p>;
  }

  const hoveredEdge = hoverEdgeId ? graph.edges.find((e) => e.id === hoverEdgeId) : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted px-2">
        <span>Inflows / Sources</span>
        <span>Your Accounts</span>
        <span>Outflows / Destinations</span>
      </div>
      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${layout.W} ${layout.H}`} className="w-full min-w-[600px] h-auto select-none" role="img" aria-label="Period money flow diagram">
          {layout.ribbons.map(({ edge, d, color }) => {
            const active =
              hoverEdgeId === edge.id ||
              (hoverNodeId !== null && (edge.fromId === hoverNodeId || edge.toId === hoverNodeId));
            const dimmed = (hoverEdgeId !== null || hoverNodeId !== null) && !active;
            return (
              <path
                key={edge.id}
                d={d}
                fill={color}
                fillOpacity={active ? 0.58 : dimmed ? 0.08 : 0.28}
                className="cursor-pointer transition-opacity duration-150"
                onMouseEnter={() => setHoverEdgeId(edge.id)}
                onMouseLeave={() => setHoverEdgeId(null)}
                onClick={() => onSelectEdge?.(edge)}
              >
                <title>{`${edge.fromLabel} → ${edge.toLabel}: ${formatMoney(edge.amountMinor, currency)} (${edge.count} entries)`}</title>
              </path>
            );
          })}

          {layout.positioned.map((n) => {
            const color = NODE_COLOR(n);
            const isLeft = n.group === "source";
            const isRight = n.group === "destination";
            const labelX = isLeft ? n.x - 8 : isRight ? n.x + layout.nodeW + 8 : n.x + layout.nodeW / 2;
            const anchor = isLeft ? "end" : isRight ? "start" : "middle";
            const labelY = isLeft || isRight ? n.y + n.h / 2 : n.y - 5;
            return (
              <g
                key={n.id}
                className="cursor-pointer"
                onMouseEnter={() => setHoverNodeId(n.id)}
                onMouseLeave={() => setHoverNodeId(null)}
                onClick={() => onSelectNode?.(n)}
              >
                <rect x={n.x} y={n.y} width={layout.nodeW} height={n.h} rx={3} fill={color} />
                <text
                  x={labelX}
                  y={isLeft || isRight ? labelY - 3 : labelY}
                  textAnchor={anchor}
                  className="fill-[var(--ink)] text-[11px] font-medium"
                >
                  {n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}
                </text>
                {isLeft || isRight ? (
                  <text x={labelX} y={labelY + 10} textAnchor={anchor} className="fill-[var(--muted)] text-[10px] tabular-nums">
                    {formatMoney(n.totalMinor, currency, { compact: true })}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="min-h-6 flex items-center justify-between text-xs text-muted px-1">
        {hoveredEdge ? (
          <span className="flex items-center gap-1.5 text-ink font-medium">
            {hoveredEdge.fromLabel} <ArrowRight className="size-3.5 text-accent" /> {hoveredEdge.toLabel} ·{" "}
            <span className="tabular-nums">{formatMoney(hoveredEdge.amountMinor, currency)}</span> ({hoveredEdge.count} {hoveredEdge.count === 1 ? "entry" : "entries"}) — click to inspect
          </span>
        ) : (
          <span>Click any flow ribbon or node to inspect its underlying entries and create a tracked trail.</span>
        )}
      </div>
    </div>
  );
}
