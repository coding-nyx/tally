import { useEffect, useState } from "react";
import { useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Field, Input, Select, Sheet } from "@/components/ui/primitives";
import { parseMoneyInput, minorToInput } from "@/lib/core/money";
import { todayISO } from "@/lib/core/dates";
import { HOLDING_LABEL } from "@/components/format";

const HOLDING_PLACEHOLDER: Record<string, string> = {
  mutual_fund: "e.g. Parag Parikh Flexi Cap",
  stock: "e.g. Infosys / NIFTYBEES",
  etf: "e.g. Nifty 50 ETF",
  fixed_deposit: "e.g. HDFC 1-Year FD",
  recurring_deposit: "e.g. SBI Monthly RD",
  gold: "e.g. Sovereign Gold Bond",
  ppf: "e.g. SBI PPF Account",
  epf: "e.g. Employer EPF",
  nps: "e.g. NPS Tier 1",
  bond: "e.g. RBI Floating Rate Bond",
  crypto: "e.g. Bitcoin / ETH",
  other: "e.g. Holding name",
};

export function HoldingSheet({ open, onOpenChange, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string }) {
  const { currency } = usePrefs();
  const [type, setType] = useState("mutual_fund"); const [name, setName] = useState(""); const [identifier, setId] = useState(""); const [units, setUnits] = useState(""); const [cost, setCost] = useState(""); const [value, setValue] = useState(""); const [rate, setRate] = useState(""); const [date, setDate] = useState(todayISO()); const [maturity, setMaturity] = useState("");
  const act = useAction("create_holding", { success: "Holding added", onSuccess: () => onOpenChange(false) });
  useEffect(() => { if (open) { setName(""); setId(""); setUnits(""); setCost(""); setValue(""); setRate(""); setDate(todayISO()); setMaturity(""); } }, [open]);
  const deposit = ["fixed_deposit", "recurring_deposit", "ppf", "epf", "nps", "bond"].includes(type);
  return <Sheet open={open} onOpenChange={onOpenChange} title="Add holding">
    <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); const bps = rate.trim() ? Math.round(Number(rate) * 100) : undefined; act.mutate({ currency, accountId, type, name, identifier: identifier || undefined, maturityDate: maturity || undefined, expectedRateBps: Number.isFinite(bps) ? bps : undefined, initial: cost || value ? { date, units: units ? Number(units) : undefined, costMinor: parseMoneyInput(cost) ?? 0, valueMinor: parseMoneyInput(value) ?? parseMoneyInput(cost) ?? 0 } : undefined }); }}>
      <Field label="Type" className="col-span-2"><Select value={type} onChange={(e) => setType(e.target.value)}>{Object.entries(HOLDING_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field label="Name" className="col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={HOLDING_PLACEHOLDER[type] ?? "e.g. Holding name"} required autoFocus /></Field>
      <Field label="Identifier" hint="ISIN, folio, FD number"><Input value={identifier} onChange={(e) => setId(e.target.value)} /></Field>
      {deposit ? <Field label="Maturity date"><Input type="date" value={maturity} onChange={(e) => setMaturity(e.target.value)} /></Field> : <Field label="Units / grams"><Input inputMode="decimal" value={units} onChange={(e) => setUnits(e.target.value)} /></Field>}
      <Field label="Amount invested"><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
      <Field label="Current value" hint="Defaults to invested"><Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
      <Field label="Expected return % p.a." hint="Used for growth projection"><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="10.0" /></Field>
      <Field label="As of"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Add</Button></div>
    </form>
  </Sheet>;
}
export function ValuationSheet({ open, onOpenChange, holding }: { open: boolean; onOpenChange: (v: boolean) => void; holding: any }) {
  const { currency } = usePrefs();
  const [units, setUnits] = useState(""); const [cost, setCost] = useState(""); const [value, setValue] = useState(""); const [date, setDate] = useState(todayISO()); const [note, setNote] = useState("");
  useEffect(() => { if (open && holding) { setUnits(holding.latest?.units ? String(holding.latest.units) : ""); setCost(holding.latest ? minorToInput(holding.latest.costMinor) : ""); setValue(holding.latest ? minorToInput(holding.latest.valueMinor) : ""); setDate(todayISO()); setNote(""); } }, [open, holding]);
  const act = useAction("record_valuation", { success: "Valuation recorded", onSuccess: () => onOpenChange(false) });
  if (!holding) return null;
  return <Sheet open={open} onOpenChange={onOpenChange} title={`Update ${holding.name}`} description="Record what the holding is worth now. History is kept.">
    <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, holdingId: holding.id, date, units: units ? Number(units) : null, costMinor: parseMoneyInput(cost) ?? 0, valueMinor: parseMoneyInput(value) ?? 0, note }); }}>
      <Field label="Current value"><Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus /></Field>
      <Field label="Amount invested"><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
      <Field label="Units / grams"><Input inputMode="decimal" value={units} onChange={(e) => setUnits(e.target.value)} /></Field>
      <Field label="As of"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label="Note" className="col-span-2"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
      <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
    </form>
  </Sheet>;
}
