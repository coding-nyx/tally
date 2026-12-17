import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  Scripts,
  useMatches,
  useNavigate,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";
import { useEffect, useState } from "react";
import {
  LayoutDashboard,
  ArrowLeftRight,
  Landmark,
  TrendingUp,
  Upload,
  Receipt,
  Sparkles,
  Settings,
  Plus,
  Moon,
  Sun,
  Monitor,
  MoreHorizontal,
  Repeat,
  Scale,
  GitBranch,
  ChevronRight,
  Eye,
  EyeOff,
} from "lucide-react";
import { queryClient } from "@/lib/api";
import {
  usePrefs,
  setPrefs,
  applyTheme,
  applyPrivacyBlur,
  PREFS_STORAGE_KEY,
  type ThemePref,
} from "@/lib/prefs";
import { TransactionSheet } from "@/components/transaction-sheet";
import { EcosystemSwitcher } from "@/components/ecosystem-switcher";
import appCss from "../styles.css?url";

const ANTI_FOUC_SCRIPT = `try{var p=JSON.parse(localStorage.getItem('${PREFS_STORAGE_KEY}')||'{}');if(p.theme&&p.theme!=='system')document.documentElement.setAttribute('data-theme',p.theme);if(p.privacyBlur)document.documentElement.classList.add('privacy-blur')}catch(e){}`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "Tally" },
      {
        name: "description",
        content:
          "Your finances in one private workspace: accounts, cards, loans, investments, imports, salary and tax.",
      },
      { name: "theme-color", content: "#F7F5F0" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&family=Newsreader:opsz,wght@6..72,500;6..72,600&display=swap",
      },
      { rel: "icon", type: "image/svg+xml", href: `${import.meta.env.BASE_URL}favicon.svg` },
      { rel: "stylesheet", href: appCss },
    ],
    scripts: [{ children: ANTI_FOUC_SCRIPT }],
  }),
  component: RootLayout,
  notFoundComponent: () => (
    <div className="p-10 text-center">
      <p className="font-display text-2xl">Page not found</p>
      <Link to="/" className="mt-2 inline-block text-sm text-accent underline">
        Back home
      </Link>
    </div>
  ),
});

const NAV = [
  { to: "/", label: "Home", icon: LayoutDashboard, group: "Overview" },
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight, group: "Overview" },
  { to: "/accounts", label: "Accounts", icon: Landmark, group: "Overview" },
  { to: "/investments", label: "Investments", icon: TrendingUp, group: "Overview" },
  { to: "/flow", label: "Money flow", icon: GitBranch, group: "Overview" },
  { to: "/subscriptions", label: "Subscriptions", icon: Repeat, group: "Tools" },
  { to: "/reconcile", label: "Reconcile", icon: Scale, group: "Tools" },
  { to: "/import", label: "Import", icon: Upload, group: "Tools" },
  { to: "/salary", label: "Salary & tax", icon: Receipt, group: "Tools" },
  { to: "/assistant", label: "Assistant", icon: Sparkles, group: "Tools" },
  { to: "/settings", label: "Settings", icon: Settings, group: "Workspace" },
] as const;

const GROUPS = ["Overview", "Tools", "Workspace"] as const;

const THEME_LABEL: Record<ThemePref, string> = {
  system: "system",
  light: "paper",
  dark: "obsidian",
  oled: "oled",
};

const MORE_BENTO_GRID = [
  { to: "/investments", label: "Investments", sub: "Holdings · SIP", icon: TrendingUp },
  { to: "/flow", label: "Money flow", sub: "Sankey · Cash", icon: GitBranch },
  { to: "/subscriptions", label: "Subscriptions", sub: "Recurring bills", icon: Repeat },
  { to: "/reconcile", label: "Reconcile", sub: "Balance check", icon: Scale },
  { to: "/import", label: "Import", sub: "CSV · PDF · OCR", icon: Upload },
  { to: "/salary", label: "Salary & tax", sub: "Payslips · Tax", icon: Receipt },
] as const;

function RootLayout() {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <QueryClientProvider client={queryClient}>
          <AppShell />
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}

function AppShell() {
  const prefs = usePrefs();
  const navigate = useNavigate();
  const matches = useMatches();
  const [addOpen, setAddOpen] = useState(false);
  const [bentoOpen, setBentoOpen] = useState(false);
  const [systemDark, setSystemDark] = useState(false);

  const activeRouteId = matches[matches.length - 1]?.routeId ?? "";

  useEffect(() => {
    applyTheme(prefs.theme);
  }, [prefs.theme]);

  useEffect(() => {
    applyPrivacyBlur(prefs.privacyBlur);
  }, [prefs.privacyBlur]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && bentoOpen) {
        e.preventDefault();
        setBentoOpen(false);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "a") {
        e.preventDefault();
        setAddOpen(true);
      } else if (key === "l") {
        e.preventDefault();
        const next = !prefs.privacyBlur;
        setPrefs({ privacyBlur: next });
        toast.info(next ? "Amounts blurred (L)" : "Amounts visible");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bentoOpen, prefs.privacyBlur]);

  const ThemeIcon = prefs.theme === "light" ? Sun : prefs.theme === "system" ? Monitor : Moon;
  const cycleTheme = () => {
    const order: ThemePref[] = ["light", "dark", "oled", "system"];
    const next = order[(order.indexOf(prefs.theme) + 1) % order.length];
    setPrefs({ theme: next });
  };
  const resolvedToastTheme: "light" | "dark" =
    prefs.theme === "light" ? "light" : prefs.theme === "system" ? (systemDark ? "dark" : "light") : "dark";

  const isHomeActive = activeRouteId === "/";
  const isTxActive = activeRouteId === "/transactions";
  const isAccountsActive = activeRouteId === "/accounts" || activeRouteId === "/accounts_/$id";
  const isMoreActive = [
    "/investments",
    "/flow",
    "/subscriptions",
    "/reconcile",
    "/import",
    "/import_/$id",
    "/salary",
    "/assistant",
    "/settings",
  ].includes(activeRouteId);

  const openBentoRoute = (
    to:
      | "/investments"
      | "/flow"
      | "/subscriptions"
      | "/reconcile"
      | "/import"
      | "/salary"
      | "/assistant"
      | "/settings",
  ) => {
    setBentoOpen(false);
    void navigate({ to });
  };

  return (
    <>
      <div className="min-h-screen lg:flex lg:h-screen lg:overflow-hidden bg-paper text-ink">
        {/* Sapphire-aligned 280px Architectural Sidebar (Desktop lg+) */}
        <aside className="no-print hidden lg:flex w-[280px] shrink-0 flex-col justify-between border-r border-line-strong bg-subtle px-5 py-6">
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Brand Header */}
            <div className="flex items-center justify-between border-b border-line pb-5">
              <Link to="/" className="flex items-center gap-3 min-w-0">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent text-accent-fg font-display text-lg font-bold">
                  T
                </div>
                <div className="min-w-0">
                  <div className="font-display truncate text-xl font-bold leading-none tracking-tight text-ink">
                    Tally
                  </div>
                  <div className="font-mono-label mt-1 truncate text-[11px] text-faint">
                    Private Ledger
                  </div>
                </div>
              </Link>
              <div className="seg !p-0.5">
                {(["INR", "USD"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={prefs.currency === c}
                    onClick={() => setPrefs({ currency: c })}
                    className="!min-h-6 !px-2 !text-[11px]"
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            <EcosystemSwitcher className="mt-4" />

            {/* Add Entry Hero CTA */}
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="mt-5 flex h-11 w-full items-center justify-between gap-2.5 whitespace-nowrap rounded-md bg-accent px-4 text-[13px] font-medium uppercase tracking-[0.06em] text-accent-fg transition-opacity hover:opacity-92 active:scale-[0.99]"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="size-4 shrink-0" />
                <span>Add Entry</span>
              </span>
              <span className="font-mono text-[11px] rounded px-1.5 py-0.5 bg-white/15">A</span>
            </button>

            {/* Navigation Groups */}
            <nav
              className="mt-6 flex-1 space-y-5 overflow-y-auto pr-0.5"
              aria-label="Main navigation"
            >
              {GROUPS.map((group) => (
                <div key={group}>
                  <div className="font-mono-label mb-2 pl-1.5 text-[11px] tracking-[0.14em] text-faint">
                    {group}
                  </div>
                  <ul className="space-y-1">
                    {NAV.filter((n) => n.group === group).map((n) => (
                      <li key={n.to}>
                        <Link
                          to={n.to}
                          activeOptions={{ exact: n.to === "/" }}
                          className="nav-link"
                        >
                          <n.icon className="size-4 shrink-0" aria-hidden />
                          <span className="truncate">{n.label}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          </div>

          {/* Sidebar Footer: Theme cycler + Privacy Blur */}
          <div className="flex items-center justify-between border-t border-line pt-4">
            <button
              type="button"
              onClick={cycleTheme}
              title={`Theme: ${THEME_LABEL[prefs.theme]} (click to cycle)`}
              className="font-mono-label flex items-center gap-2 text-[11.5px] text-faint transition-opacity hover:opacity-80"
            >
              <ThemeIcon className="size-3.5" />
              <span>{THEME_LABEL[prefs.theme]}</span>
            </button>
            <button
              type="button"
              onClick={() => setPrefs({ privacyBlur: !prefs.privacyBlur })}
              title={prefs.privacyBlur ? "Show amounts (L)" : "Blur amounts (L)"}
              aria-label={prefs.privacyBlur ? "Show amounts" : "Blur amounts"}
              className={`flex size-8 items-center justify-center rounded-md transition-colors hover:bg-surface ${
                prefs.privacyBlur ? "text-accent bg-accent-soft" : "text-faint hover:text-ink"
              }`}
            >
              {prefs.privacyBlur ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
            </button>
          </div>
        </aside>

        {/* Main Viewport */}
        <div className="min-w-0 flex-1 flex flex-col lg:h-screen lg:overflow-hidden">
          {/* Mobile Header (<lg) */}
          <header className="no-print lg:hidden sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-line bg-paper/95 backdrop-blur-md px-4 py-2.5">
            <Link to="/" className="flex items-center gap-2.5 min-w-0">
              <span className="grid size-7 shrink-0 place-items-center rounded-md bg-accent text-accent-fg font-display font-bold">
                T
              </span>
              <span className="font-display text-lg font-bold tracking-tight truncate">Tally</span>
            </Link>
            <div className="flex items-center gap-1.5">
              <div className="seg !p-0.5">
                {(["INR", "USD"] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={prefs.currency === c}
                    onClick={() => setPrefs({ currency: c })}
                    className="!min-h-6 !px-2 !text-[11px]"
                  >
                    {c}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={cycleTheme}
                aria-label={`Theme: ${THEME_LABEL[prefs.theme]}`}
                className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-ink"
              >
                <ThemeIcon className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setPrefs({ privacyBlur: !prefs.privacyBlur })}
                aria-label={prefs.privacyBlur ? "Show amounts" : "Blur amounts"}
                className={`flex size-8 items-center justify-center rounded-md hover:bg-subtle ${
                  prefs.privacyBlur ? "text-accent" : "text-muted hover:text-ink"
                }`}
              >
                {prefs.privacyBlur ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
              </button>
            </div>
          </header>

          {/* Screen Content */}
          <main className="flex-1 min-h-0 lg:overflow-y-auto px-4 py-5 pb-28 sm:px-6 md:py-7 lg:px-10 lg:py-8">
            <div className="max-w-[78rem] w-full mx-auto">
              <Outlet />
            </div>
          </main>

          {/* Mobile Sculpted Floating Capsule Dock (<lg) — icon-only ••• matching Almanac */}
          <div className="no-print pointer-events-none fixed inset-x-0 bottom-4 z-30 flex items-center justify-center gap-2.5 px-3 pb-[env(safe-area-inset-bottom)] lg:hidden">
            <div className="dock-capsule pointer-events-auto flex max-w-full items-center gap-0.5 rounded-full px-1.5 py-1.5">
              <Link
                to="/"
                className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors ${
                  isHomeActive ? "bg-ink text-paper" : "text-muted hover:text-ink"
                }`}
              >
                <LayoutDashboard className="size-4 shrink-0" />
                <span>Home</span>
              </Link>

              <Link
                to="/transactions"
                className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors ${
                  isTxActive ? "bg-ink text-paper" : "text-muted hover:text-ink"
                }`}
              >
                <ArrowLeftRight className="size-4 shrink-0" />
                <span>Entries</span>
              </Link>

              <Link
                to="/accounts"
                className={`flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors ${
                  isAccountsActive ? "bg-ink text-paper" : "text-muted hover:text-ink"
                }`}
              >
                <Landmark className="size-4 shrink-0" />
                <span>Accounts</span>
              </Link>

              <button
                type="button"
                onClick={() => setBentoOpen(true)}
                aria-label="More tools"
                title="More tools"
                className={`flex size-10 shrink-0 items-center justify-center rounded-full transition-colors ${
                  isMoreActive || bentoOpen ? "bg-ink text-paper" : "text-muted hover:text-ink"
                }`}
              >
                <MoreHorizontal className="size-4.5 shrink-0" />
              </button>
            </div>

            {/* Detached Accent + Add Entry Orb */}
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              aria-label="Add entry"
              title="Add entry (A)"
              className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg shadow-lg transition-transform active:scale-95"
            >
              <Plus className="size-5" />
            </button>
          </div>

          {/* Bento More Hub Bottom Sheet (<lg) */}
          {bentoOpen ? (
            <div
              className="fixed inset-0 z-40 flex items-end bg-black/45 backdrop-blur-xs lg:hidden"
              onClick={() => setBentoOpen(false)}
            >
              <div
                className="max-h-[85vh] w-full overflow-y-auto rounded-t-2xl border-t border-line-strong bg-paper p-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mx-auto mb-3.5 h-1 w-10 rounded-full bg-line-strong opacity-60" />
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="font-display text-xl font-semibold text-ink">More Tools</h2>
                  <span className="font-mono-label text-[11px] text-faint">
                    {prefs.currency} Ledger
                  </span>
                </div>

                {/* Assistant Hero Card */}
                <button
                  type="button"
                  onClick={() => openBentoRoute("/assistant")}
                  className="mb-2.5 flex w-full items-center gap-3.5 rounded-[var(--radius-lg)] border border-line-strong bg-surface p-3.5 text-left transition-colors hover:bg-subtle"
                >
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                    <Sparkles className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-ink">Assistant</div>
                    <div className="text-xs text-muted">Ask &amp; stage ledger edits</div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-faint" />
                </button>

                {/* 2-Column Bento Grid */}
                <div className="mb-2.5 grid grid-cols-2 gap-2.5">
                  {MORE_BENTO_GRID.map((item) => (
                    <button
                      key={item.to}
                      type="button"
                      onClick={() => openBentoRoute(item.to)}
                      className="min-w-0 rounded-[var(--radius-lg)] border border-line-strong bg-surface p-3.5 text-left transition-colors hover:bg-subtle"
                    >
                      <div className="mb-2 flex size-8 items-center justify-center rounded-md bg-subtle text-accent">
                        <item.icon className="size-4" />
                      </div>
                      <div className="text-sm font-semibold text-ink">{item.label}</div>
                      <div className="font-mono-label mt-0.5 text-[10.5px] text-faint">
                        {item.sub}
                      </div>
                    </button>
                  ))}
                </div>

                {/* Settings Footer Card */}
                <button
                  type="button"
                  onClick={() => openBentoRoute("/settings")}
                  className="flex w-full items-center gap-3.5 rounded-[var(--radius-lg)] border border-line-strong bg-surface p-3.5 text-left transition-colors hover:bg-subtle"
                >
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-subtle text-muted">
                    <Settings className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-ink">Settings</div>
                    <div className="text-xs text-muted">Theme · Budgets · MCP &amp; CSV</div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-faint" />
                </button>

                <div className="mt-3">
                  <EcosystemSwitcher />
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <TransactionSheet open={addOpen} onOpenChange={setAddOpen} />
      <Toaster
        theme={resolvedToastTheme}
        position="bottom-left"
        richColors
        closeButton={false}
        toastOptions={{ className: "font-sans" }}
      />
    </>
  );
}
