export function EcosystemSwitcher({ className = "" }: { className?: string }) {
  const apps = [
    {
      id: "hub",
      label: "Hub",
      href: "/hub/",
      current: false,
    },
    {
      id: "sapphire",
      label: "Sapphire",
      href: "/notes/",
      current: false,
    },
    {
      id: "almanac",
      label: "Almanac",
      href: "/journal/",
      current: false,
    },
    {
      id: "tally",
      label: "Tally",
      href: (import.meta.env.BASE_URL || "/finance/").replace(/\/?$/, "/"),
      current: true,
    },
  ] as const;

  return (
    <nav
      aria-label="Ecosystem apps"
      className={`grid grid-cols-4 gap-1 rounded-md border border-line bg-paper p-1 text-[11px] ${className}`}
    >
      {apps.map((app) => (
        <a
          key={app.id}
          href={app.href}
          aria-current={app.current ? "page" : undefined}
          className={
            app.current
              ? "rounded border border-line-strong bg-surface px-1.5 py-1 text-center font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              : "rounded border border-transparent px-1.5 py-1 text-center text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          }
        >
          {app.label}
        </a>
      ))}
    </nav>
  );
}
