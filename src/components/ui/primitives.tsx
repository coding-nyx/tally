import {
  forwardRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2 } from "lucide-react";
import { formatMoney, type Currency } from "@/lib/core/money";

export const cn = (...inputs: Array<string | false | null | undefined>) => twMerge(clsx(inputs));

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: "primary" | "quiet" | "danger" | "outline" | "ghost";
    size?: "sm" | "md" | "lg" | "icon";
    loading?: boolean;
  }
>(({ className, variant = "outline", size = "md", loading, children, disabled, ...props }, ref) => (
  <button
    ref={ref}
    disabled={disabled || loading}
    className={cn(
      "btn",
      `btn-${variant}`,
      size === "sm" && "btn-sm",
      size === "lg" && "btn-lg",
      size === "icon" && "btn-icon",
      className,
    )}
    {...props}
  >
    {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
    {children}
  </button>
));
Button.displayName = "Button";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn("field", className)} {...props} />,
);
Input.displayName = "Input";

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn("field min-h-24 py-2", className)} {...props} />
  ),
);
Textarea.displayName = "Textarea";

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref} className={cn("field select", className)} {...props}>
      {children}
    </select>
  ),
);
Select.displayName = "Select";

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5 min-w-0", className)}>
      <span className="font-mono-label text-[11px] font-medium text-muted">{label}</span>
      {children}
      {error ? (
        <span className="text-xs text-expense">{error}</span>
      ) : hint ? (
        <span className="text-xs text-faint">{hint}</span>
      ) : null}
    </label>
  );
}

export function Money({
  minor,
  currency,
  className,
  sign,
  compact,
  tone,
}: {
  minor: number | null | undefined;
  currency: Currency;
  className?: string;
  sign?: boolean;
  compact?: boolean;
  tone?: "auto" | "none";
}) {
  const t =
    tone === "none"
      ? ""
      : minor && minor < 0
        ? "text-expense"
        : sign && minor && minor > 0
          ? "text-income"
          : "";
  return (
    <span className={cn("tabular-nums whitespace-nowrap", t, className)} data-private-amount>
      {formatMoney(minor, currency, { sign, compact })}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2 pb-1", className)}>
      {back}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-semibold tracking-tight leading-tight text-ink">
            {title}
          </h1>
          {subtitle ? <p className="mt-1 text-sm text-muted max-w-2xl">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
    </div>
  );
}

export function Panel({
  title,
  action,
  children,
  className,
  subtitle,
  compact,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <section className={cn("panel", compact && "!p-4", className)}>
      {title || action ? (
        <header className="mb-3.5 flex flex-wrap items-start justify-between gap-2.5 sm:gap-3">
          <div className="min-w-0 flex-1">
            {title ? (
              <h2 className="font-display text-lg font-semibold tracking-tight leading-tight">
                {title}
              </h2>
            ) : null}
            {subtitle ? <p className="mt-0.5 text-xs text-muted">{subtitle}</p> : null}
          </div>
          {action ? <div className="max-w-full shrink-0">{action}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone,
  icon,
  badge,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "income" | "expense" | "neutral";
  icon?: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-line bg-surface px-3.5 sm:px-4 py-3.5 min-w-0 flex flex-col justify-start">
      <div className="flex items-center justify-between gap-2">
        <p className="font-mono-label text-[11px] font-medium text-muted">{label}</p>
        {badge ?? (icon ? <span className="text-faint shrink-0">{icon}</span> : null)}
      </div>
      <p
        className={cn(
          "font-display text-xl sm:text-2xl font-semibold tabular-nums tracking-tight leading-tight mt-1.5 whitespace-nowrap",
          tone === "income" && "text-income",
          tone === "expense" && "text-expense",
        )}
        data-private-amount
      >
        {value}
      </p>
      {sub ? <p className="text-xs text-faint mt-1">{sub}</p> : null}
    </div>
  );
}

export function Empty({
  title,
  hint,
  action,
  plain,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  plain?: boolean;
}) {
  return (
    <div
      className={cn(
        "px-6 text-center",
        plain
          ? "py-8"
          : "rounded-[var(--radius-lg)] border border-line bg-surface py-10",
      )}
    >
      <p className="font-display text-lg font-semibold text-ink">{title}</p>
      {hint ? <p className="mt-1 text-sm text-muted max-w-md mx-auto">{hint}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted justify-center">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton h-4 w-full", className)} aria-hidden />;
}

export function ErrorNote({ error }: { error: { message: string } | null | undefined }) {
  if (!error) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-expense/30 bg-expense/5 px-3.5 py-2.5 text-sm text-expense"
    >
      {error.message}
    </p>
  );
}

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className={cn("dialog", wide && "dialog-wide")}
          aria-describedby={description ? undefined : undefined}
        >
          <div className="flex items-start justify-between gap-3 mb-4 pb-3 border-b border-line">
            <div>
              <Dialog.Title className="font-display text-xl font-semibold tracking-tight">
                {title}
              </Dialog.Title>
              {description ? (
                <Dialog.Description className="text-sm text-muted mt-0.5">
                  {description}
                </Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">{title}</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Pill({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "income" | "expense" | "accent" | "warn";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-tight",
        tone === "neutral" && "bg-track text-muted",
        tone === "income" && "bg-income/12 text-income",
        tone === "expense" && "bg-expense/12 text-expense",
        tone === "accent" && "bg-accent-soft text-accent",
        tone === "warn" &&
          "border border-[var(--accent-lock-border)] bg-[var(--accent-lock-container)] text-[var(--accent-lock)]",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: ReactNode }>;
  className?: string;
}) {
  return (
    <div className={cn("seg", className)} role="group">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Progress({
  value,
  max,
  tone,
}: {
  value: number;
  max: number;
  tone?: "accent" | "expense" | "income" | "warn";
}) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div
      className="track"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          "track-fill",
          tone === "expense" && "bg-expense",
          tone === "income" && "bg-income",
          tone === "warn" && "bg-warn",
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:cursor-not-allowed",
        checked ? "border-accent bg-accent" : "border-line-strong bg-track",
        className,
      )}
    >
      <span
        className={cn(
          "pointer-events-none block size-4.5 rounded-full bg-surface shadow-xs transition-transform",
          checked ? "translate-x-5.5" : "translate-x-0.5",
        )}
      />
    </button>
  );
}
