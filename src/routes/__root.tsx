import { createRootRoute, HeadContent, Link, Outlet, Scripts, useRouterState } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { useEffect, useState } from "react";
import { LayoutDashboard, ArrowLeftRight, Landmark, TrendingUp, Upload, Receipt, Sparkles, Settings, Plus, Moon, Sun, Monitor, Menu } from "lucide-react";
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
      { name: "theme-color", content: "#f3f1ec" },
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
  { to: "/", label: "Home", icon: LayoutDashboard },
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { to: "/accounts", label: "Accounts", icon: Landmark },
  { to: "/investments", label: "Investments", icon: TrendingUp },
  { to: "/import", label: "Import", icon: Upload },
  { to: "/salary", label: "Salary & tax", icon: Receipt },
  { to: "/assistant", label: "Assistant", icon: Sparkles },
  { to: "/settings", label: "Settings", icon: Settings },
] as const;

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
  return (
    <html lang="en" suppressHydrationWarning>
      <head><HeadContent /></head>
      <body>
        <QueryClientProvider client={queryClient}>
          <div className="min-h-screen lg:grid lg:grid-cols-[15rem_1fr]">
            <aside className="hidden lg:flex flex-col gap-1 border-r border-line bg-surface px-3 py-5 sticky top-0 h-screen">
              <Link to="/" className="flex items-center gap-2 px-2 mb-5">
                <span className="grid size-8 place-items-center rounded-lg bg-accent text-accent-fg font-display text-lg font-semibold">T</span>
                <span className="font-display text-xl font-semibold">Tally</span>
              </Link>
              <Button variant="primary" className="mb-4 justify-start" onClick={() => setAddOpen(true)}><Plus className="size-4" /> Add entry <span className="kbd ml-auto">A</span></Button>
              {NAV.map((n) => <Link key={n.to} to={n.to} className="nav-link" activeOptions={{ exact: n.to === "/" }}><n.icon className="size-4" aria-hidden />{n.label}</Link>)}
              <div className="mt-auto flex items-center gap-2 px-1">
                <div className="seg">
                  {(["INR", "USD"] as const).map((c) => <button key={c} type="button" aria-pressed={prefs.currency === c} onClick={() => setPrefs({ currency: c })}>{c}</button>)}
                </div>
                <Button variant="ghost" size="icon" aria-label={`Theme: ${prefs.theme}`} title={`Theme: ${prefs.theme}`} onClick={cycleTheme}><ThemeIcon className="size-4" /></Button>
              </div>
            </aside>
            <div className="min-w-0 flex flex-col">
              <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-line bg-surface/95 backdrop-blur px-4 py-2.5">
                <Link to="/" className="flex items-center gap-2"><span className="grid size-7 place-items-center rounded-md bg-accent text-accent-fg font-display font-semibold">T</span><span className="font-display text-lg font-semibold">Tally</span></Link>
                <div className="flex items-center gap-1.5">
                  <div className="seg">{(["INR", "USD"] as const).map((c) => <button key={c} type="button" aria-pressed={prefs.currency === c} onClick={() => setPrefs({ currency: c })}>{c}</button>)}</div>
                  <Button variant="ghost" size="icon" aria-label="Theme" onClick={cycleTheme}><ThemeIcon className="size-4" /></Button>
                </div>
              </header>
              <main className="flex-1 px-4 py-5 pb-24 lg:px-8 lg:py-7 lg:pb-10 max-w-7xl w-full mx-auto">
                <Outlet />
              </main>
              <nav className="tab-bar lg:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-5 border-t border-line bg-surface/95 backdrop-blur px-1 pb-[env(safe-area-inset-bottom)]" aria-label="Primary">
                {NAV.slice(0, 2).map((n) => <Link key={n.to} to={n.to} className="nav-link" activeOptions={{ exact: n.to === "/" }}><n.icon className="size-5" />{n.label}</Link>)}
                <button type="button" className="nav-link" onClick={() => setAddOpen(true)} aria-label="Add entry"><span className="grid size-9 place-items-center rounded-full bg-accent text-accent-fg -mt-4 shadow-lg"><Plus className="size-5" /></span>Add</button>
                <Link to="/accounts" className="nav-link"><Landmark className="size-5" />Accounts</Link>
                <button type="button" className="nav-link" data-status={["/assistant", "/settings", "/salary", "/investments", "/import"].some((p) => pathname.startsWith(p)) ? "active" : undefined} onClick={() => setMoreOpen(true)}><Menu className="size-5" />More</button>
              </nav>
              {moreOpen ? (
                <div className="lg:hidden fixed inset-0 z-40" onClick={() => setMoreOpen(false)}>
                  <div className="absolute inset-0 bg-black/40" />
                  <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-line bg-surface p-3 pb-[calc(env(safe-area-inset-bottom)+1rem)]" onClick={(e) => e.stopPropagation()}>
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
