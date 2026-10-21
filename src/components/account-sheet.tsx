import { useEffect, useState } from "react";
import { useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Field, Input, Sheet, Segmented } from "@/components/ui/primitives";
import { parseMoneyInput, minorToInput } from "@/lib/core/money";
import { todayISO } from "@/lib/core/dates";
import type { AccountView, AccountType } from "@/lib/core/ledger.server";

const TYPES: Array<{ value: AccountType; label: string }> = [{ value: "bank", label: "Bank" }, { value: "cash", label: "Cash" }, { value: "credit_card", label: "Credit card" }, { value: "loan", label: "Loan" }, { value: "investment", label: "Investment" }];
const COLORS = ["#243044", "#1a6240", "#b5542a", "#5a4c9a", "#8a6d1f", "#1f7a8c", "#a83a5e", "#2f5f8f", "#6b4f3a", "#4a5d73"];
export function AccountSheet({ open, onOpenChange, edit }: { open: boolean; onOpenChange: (o: boolean) => void; edit?: AccountView | null }) {
  const { currency } = usePrefs();
  const [type, setType] = useState<AccountType>("bank");
  const [name, setName] = useState(""); const [institution, setInstitution] = useState(""); const [lastFour, setLastFour] = useState(""); const [color, setColor] = useState(COLORS[0]);
  const [opening, setOpening] = useState(""); const [openingDate, setOpeningDate] = useState(todayISO());
  const [limit, setLimit] = useState(""); const [statementDay, setStatementDay] = useState(""); const [dueDay, setDueDay] = useState(""); const [notes, setNotes] = useState("");
  useEffect(() => {
    if (!open) return;
    if (edit) { setType(edit.type); setName(edit.name); setInstitution(edit.institution ?? ""); setLastFour(edit.lastFour ?? ""); setColor(edit.color ?? COLORS[0]); setLimit(edit.cardTerms?.creditLimitMinor ? minorToInput(edit.cardTerms.creditLimitMinor) : ""); setStatementDay(edit.cardTerms?.statementDay ? String(edit.cardTerms.statementDay) : ""); setDueDay(edit.cardTerms?.dueDay ? String(edit.cardTerms.dueDay) : ""); setNotes(edit.notes ?? ""); }
    else { setType("bank"); setName(""); setInstitution(""); setLastFour(""); setColor(COLORS[Math.floor(Math.random() * COLORS.length)]); setOpening(""); setOpeningDate(todayISO()); setLimit(""); setStatementDay(""); setDueDay(""); setNotes(""); }
  }, [open, edit]);
  const create = useAction("create_account", { success: "Account added", onSuccess: () => onOpenChange(false) });
  const update = useAction("update_account", { success: "Account updated", onSuccess: () => onOpenChange(false) });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const card = type === "credit_card" ? { creditLimitMinor: parseMoneyInput(limit) ?? undefined, statementDay: statementDay ? Number(statementDay) : undefined, dueDay: dueDay ? Number(dueDay) : undefined } : {};
    if (edit) update.mutate({ currency, accountId: edit.id, name, institution, lastFour, color, notes, ...(type === "credit_card" ? { creditLimitMinor: parseMoneyInput(limit) ?? 0, statementDay: statementDay ? Number(statementDay) : 0, dueDay: dueDay ? Number(dueDay) : 0 } : {}) });
    else create.mutate({ currency, type, name, institution: institution || undefined, lastFour: lastFour || undefined, color, notes: notes || undefined, ...card, ...(opening.trim() ? { openingBalanceMinor: parseMoneyInput(opening) ?? 0, openingDate } : {}) });
  };
  const liability = type === "credit_card" || type === "loan";
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={edit ? "Edit account" : "Add account"}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!edit ? <Segmented value={type} onChange={setType} options={TYPES} className="flex-wrap" /> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name" className="col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={type === "credit_card" ? "HDFC Regalia" : type === "loan" ? "Home loan" : "HDFC Savings"} required autoFocus /></Field>
          <Field label="Bank / institution"><Input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="Optional" /></Field>
          <Field label="Last digits"><Input value={lastFour} onChange={(e) => setLastFour(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" placeholder="1234" /></Field>
          {!edit ? (<>
            <Field label={liability ? "Amount owed today" : type === "investment" ? "Amount invested so far" : "Balance on date"} hint={liability ? "Current outstanding; leave blank for zero." : "Leave blank if unknown; you can set it later."}><Input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0.00" /></Field>
            <Field label="As of"><Input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} /></Field>
          </>) : null}
          {type === "credit_card" ? (<>
            <Field label="Credit limit"><Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="0.00" /></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Statement day"><Input inputMode="numeric" value={statementDay} onChange={(e) => setStatementDay(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="15" /></Field><Field label="Due day"><Input inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="5" /></Field></div>
          </>) : null}
          <Field label="Colour" className="col-span-2"><div className="flex flex-wrap gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={color === c} className={`size-7 rounded-full border-2 ${color === c ? "border-ink" : "border-transparent"}`} style={{ background: c }} onClick={() => setColor(c)} />)}</div></Field>
          <Field label="Notes" className="col-span-2"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={create.isPending || update.isPending}>{edit ? "Save" : "Add account"}</Button></div>
      </form>
    </Sheet>
  );
}
