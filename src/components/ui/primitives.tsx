import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2 } from "lucide-react";
import { formatMoney, type Currency } from "@/lib/core/money";

export const cn = (...inputs: Array<string | false | null | undefined>) => twMerge(clsx(inputs));

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" | "danger" | "outline" | "ghost"; size?: "sm" | "md" | "lg" | "icon"; loading?: boolean }>(
  ({ className, variant = "outline", size = "md", loading, children, disabled, ...props }, ref) => (
    <button ref={ref} disabled={disabled || loading} className={cn("btn", `btn-${variant}`, size === "sm" && "btn-sm", size === "lg" && "btn-lg", size === "icon" && "btn-icon", className)} {...props}>
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </button>
  ),
);
Button.displayName = "Button";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => <input ref={ref} className={cn("field", className)} {...props} />);
Input.displayName = "Input";
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) => <textarea ref={ref} className={cn("field min-h-24 py-2", className)} {...props} />);
Textarea.displayName = "Textarea";
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...props }, ref) => <select ref={ref} className={cn("field select", className)} {...props}>{children}</select>);
Select.displayName = "Select";

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1 min-w-0", className)}>
      <span className="text-xs font-medium uppercase tracking-wide text-muted">{label}</span>
      {children}
      {error ? <span className="text-xs text-expense">{error}</span> : hint ? <span className="text-xs text-faint">{hint}</span> : null}
    </label>
  );
}
export function Money({ minor, currency, className, sign, compact, tone }: { minor: number | null | undefined; currency: Currency; className?: string; sign?: boolean; compact?: boolean; tone?: "auto" | "none" }) {
  const t = tone === "none" ? "" : minor && minor < 0 ? "text-expense" : sign && minor && minor > 0 ? "text-income" : "";
  return <span className={cn("tabular-nums", t, className)}>{formatMoney(minor, currency, { sign, compact })}</span>;
}
export function Panel({ title, action, children, className, subtitle }: { title?: ReactNode; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("panel", className)}>
      {title || action ? (
        <header className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? <h2 className="font-display text-lg font-semibold leading-tight">{title}</h2> : null}
            {subtitle ? <p className="text-sm text-muted">{subtitle}</p> : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}
export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "income" | "expense" | "neutral" }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3 min-w-0">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className={cn("font-display text-2xl font-semibold tabular-nums leading-tight mt-1 truncate", tone === "income" && "text-income", tone === "expense" && "text-expense")}>{value}</p>
      {sub ? <p className="text-xs text-faint mt-1">{sub}</p> : null}
    </div>
  );
}
export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {hint ? <p className="mt-1 text-sm text-muted">{hint}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
export function Spinner({ label = "Loading…" }: { label?: string }) {
  return <div className="flex items-center gap-2 py-8 text-sm text-muted justify-center"><Loader2 className="size-4 animate-spin" aria-hidden />{label}</div>;
}
export function ErrorNote({ error }: { error: { message: string } | null | undefined }) {
  if (!error) return null;
  return <p role="alert" className="rounded-lg border border-expense/30 bg-expense/5 px-3 py-2 text-sm text-expense">{error.message}</p>;
}
export function Sheet({ open, onOpenChange, title, description, children, wide }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode; wide?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className={cn("dialog", wide && "dialog-wide")} aria-describedby={description ? undefined : undefined}>
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <Dialog.Title className="font-display text-xl font-semibold">{title}</Dialog.Title>
              {description ? <Dialog.Description className="text-sm text-muted mt-0.5">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
            <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Close"><X className="size-4" /></Button></Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Pill({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "income" | "expense" | "accent" | "warn"; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tone === "neutral" && "bg-track text-muted", tone === "income" && "bg-income/10 text-income", tone === "expense" && "bg-expense/10 text-expense", tone === "accent" && "bg-accent/10 text-accent", tone === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300", className)}>{children}</span>;
}
export function Segmented<T extends string>({ value, onChange, options, className }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: ReactNode }>; className?: string }) {
  return (
    <div className={cn("seg", className)} role="group">
      {options.map((o) => <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}
export function Progress({ value, max, tone }: { value: number; max: number; tone?: "accent" | "expense" | "income" | "warn" }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return <div className="track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className={cn("track-fill", tone === "expense" && "bg-expense", tone === "income" && "bg-income", tone === "warn" && "bg-amber-500")} style={{ width: `${pct}%` }} /></div>;
}
