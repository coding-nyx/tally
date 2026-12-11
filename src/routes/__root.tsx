import { createRootRoute, HeadContent, Link, Outlet, Scripts, useRouterState } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { useEffect, useState } from "react";
import { LayoutDashboard, ArrowLeftRight, Landmark, TrendingUp, Upload, Receipt, Sparkles, Settings, Plus, Moon, Sun, Monitor, Menu, Repeat, Scale, GitBranch } from "lucide-react";
import { queryClient } from "@/lib/api";
import { usePrefs, setPrefs, applyTheme } from "@/lib/prefs";
import { Button } from "@/components/ui/primitives";
import { TransactionSheet } from "@/components/transaction-sheet";
import appCss from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "Tally" },
      { name: "description", content: "Your finances in one private workspace: accounts, cards, loans, investments, imports, salary and tax." },
      { name: "theme-color", content: "#f4f3ef" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&family=Newsreader:opsz,wght@6..72,500;6..72,600&display=swap" },
      { rel: "icon", type: "image/svg+xml", href: `${import.meta.env.BASE_URL}favicon.svg` },
      { rel: "stylesheet", href: appCss },
    ],
    scripts: [{ children: `try{var t=JSON.parse(localStorage.getItem('tally.prefs.v3')||'{}').theme;if(t&&t!=='system')document.documentElement.setAttribute('data-theme',t)}catch(e){}` }],
  }),
  component: RootLayout,
  notFoundComponent: () => <div className="p-10 text-center"><p className="font-display text-2xl">Page not found</p><Link to="/" className="underline">Back home</Link></div>,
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

function RootLayout() {
  const prefs = usePrefs();
  const [addOpen, setAddOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => { applyTheme(prefs.theme); }, [prefs.theme]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (e.key === "a" && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setAddOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const ThemeIcon = prefs.theme === "dark" ? Moon : prefs.theme === "light" ? Sun : Monitor;
  const cycleTheme = () => setPrefs({ theme: prefs.theme === "system" ? "dark" : prefs.theme === "dark" ? "light" : "system" });
  const toggleCurrency = () => setPrefs({ currency: prefs.currency === "INR" ? "USD" : "INR" });
  return (
    <html lang="en" suppressHydrationWarning>
      <head><HeadContent /></head>
      <body>
        <QueryClientProvider client={queryClient}>
          <div className="min-h-screen md:grid md:grid-cols-[4.5rem_1fr] lg:grid-cols-[15.5rem_1fr]">
            <aside className="hidden md:flex flex-col border-r border-line bg-surface px-2 lg:px-3.5 py-5 sticky top-0 h-screen items-center lg:items-stretch">
              <div className="flex items-center justify-center lg:justify-start px-1.5 mb-5">
                <Link to="/" className="flex items-center gap-2.5" title="Tally">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-fg font-display text-lg font-semibold shadow-sm">T</span>
                  <div className="hidden lg:block">
                    <span className="font-display text-xl font-semibold tracking-tight block leading-none">Tally</span>
                    <span className="text-[10px] font-medium uppercase tracking-widest text-faint">Ledger</span>
                  </div>
                </Link>
              </div>
              <Button variant="primary" className="mb-5 justify-center lg:justify-start w-10 px-0 lg:w-full lg:px-3.5" title="Add entry (A)" aria-label="Add entry" onClick={() => setAddOpen(true)}>
                <Plus className="size-4 shrink-0" />
                <span className="hidden lg:inline">Add entry</span>
                <span className="kbd ml-auto hidden lg:inline bg-white/15 border-white/25 text-accent-fg">A</span>
              </Button>
              <nav className="flex flex-col gap-3.5 lg:gap-4 overflow-y-auto flex-1 w-full pr-0.5" aria-label="Main navigation">
                {GROUPS.map((group) => (
                  <div key={group} className="flex flex-col gap-0.5">
                    <p className="hidden lg:block px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest text-faint">{group}</p>
                    {NAV.filter((n) => n.group === group).map((n) => (
                      <Link key={n.to} to={n.to} title={n.label} aria-label={n.label} className="nav-link justify-center lg:justify-start" activeOptions={{ exact: n.to === "/" }}>
                        <n.icon className="size-4 shrink-0" aria-hidden />
                        <span className="hidden lg:inline truncate">{n.label}</span>
                      </Link>
                    ))}
                  </div>
                ))}
              </nav>
              <div className="mt-4 pt-3 border-t border-line flex flex-col lg:flex-row items-center lg:justify-between gap-2 w-full px-1">
                <div className="hidden lg:inline-flex seg">
                  {(["INR", "USD"] as const).map((c) => <button key={c} type="button" aria-pressed={prefs.currency === c} onClick={() => setPrefs({ currency: c })}>{c}</button>)}
                </div>
                <Button variant="outline" size="sm" className="lg:hidden w-full !px-0 text-xs font-semibold" title="Switch currency" onClick={toggleCurrency}>{prefs.currency}</Button>
                <Button variant="ghost" size="icon" aria-label={`Theme: ${prefs.theme}`} title={`Theme: ${prefs.theme}`} onClick={cycleTheme}><ThemeIcon className="size-4" /></Button>
              </div>
            </aside>
            <div className="min-w-0 flex flex-col">
              <header className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-line bg-surface/95 backdrop-blur px-4 py-2.5">
                <Link to="/" className="flex items-center gap-2">
                  <span className="grid size-7 place-items-center rounded-md bg-accent text-accent-fg font-display font-semibold">T</span>
                  <span className="font-display text-lg font-semibold tracking-tight">Tally</span>
                </Link>
                <div className="flex items-center gap-1.5">
                  <div className="seg">{(["INR", "USD"] as const).map((c) => <button key={c} type="button" aria-pressed={prefs.currency === c} onClick={() => setPrefs({ currency: c })}>{c}</button>)}</div>
                  <Button variant="ghost" size="icon" aria-label="Theme" onClick={cycleTheme}><ThemeIcon className="size-4" /></Button>
                </div>
              </header>
              <main className="flex-1 px-4 py-5 pb-24 md:px-6 md:py-6 md:pb-10 lg:px-8 lg:py-7 lg:pb-12 max-w-[82rem] w-full mx-auto">
                <Outlet />
              </main>
              <nav className="tab-bar md:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 border-t border-line bg-surface/95 backdrop-blur px-1 pb-[env(safe-area-inset-bottom)]" aria-label="Primary">
                {NAV.slice(0, 2).map((n) => <Link key={n.to} to={n.to} className="nav-link" activeOptions={{ exact: n.to === "/" }}><n.icon className="size-5" />{n.label}</Link>)}
                <button type="button" className="nav-link" onClick={() => setAddOpen(true)} aria-label="Add entry"><span className="grid size-9 place-items-center rounded-full bg-accent text-accent-fg -mt-4 shadow-lg"><Plus className="size-5" /></span>Add</button>
                <Link to="/accounts" className="nav-link"><Landmark className="size-5" />Accounts</Link>
                <button type="button" className="nav-link" data-status={["/assistant", "/settings", "/salary", "/investments", "/import", "/subscriptions", "/reconcile", "/flow"].some((p) => pathname.startsWith(p)) ? "active" : undefined} onClick={() => setMoreOpen(true)}><Menu className="size-5" />More</button>
              </nav>
              {moreOpen ? (
                <div className="md:hidden fixed inset-0 z-40" onClick={() => setMoreOpen(false)}>
                  <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" />
                  <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-line bg-surface p-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
                    <p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-widest text-faint">More</p>
                    {NAV.slice(3).map((n) => <Link key={n.to} to={n.to} className="nav-link" onClick={() => setMoreOpen(false)}><n.icon className="size-5" />{n.label}</Link>)}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <TransactionSheet open={addOpen} onOpenChange={setAddOpen} />
          <Toaster position="top-center" richColors closeButton toastOptions={{ className: "font-sans" }} />
        </QueryClientProvider>
        <Scripts />
      </body>
    </html>
  );
}
