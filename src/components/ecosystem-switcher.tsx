import { BookOpen, Gem, Landmark, LayoutGrid } from "lucide-react";

export function EcosystemSwitcher({ className = "" }: { className?: string }) {
  const apps = [
    {
      id: "home",
      label: "Almanac Home",
      href: "/almanac/",
      icon: LayoutGrid,
      current: false,
    },
    {
      id: "journal",
      label: "Journal",
      href: "/almanac/journal/",
      icon: BookOpen,
      current: false,
    },
    {
      id: "sapphire",
      label: "Sapphire",
      href: "/almanac/sapphire/",
      icon: Gem,
      current: false,
    },
    {
      id: "tally",
      label: "Tally",
      href: (import.meta.env.BASE_URL || "/almanac/tally/").replace(/\/?$/, "/"),
      icon: Landmark,
      current: true,
    },
  ] as const;

  return (
    <nav
      aria-label="Almanac modules"
      className={`grid grid-cols-4 gap-1 rounded-md border border-line bg-paper p-1 ${className}`}
    >
      {apps.map((app) => {
        const Icon = app.icon;
        return (
          <a
            key={app.id}
            href={app.href}
            title={app.label}
            aria-label={app.label}
            aria-current={app.current ? "page" : undefined}
            className={
              app.current
                ? "flex h-8 items-center justify-center rounded border border-line-strong bg-surface text-accent transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                : "flex h-8 items-center justify-center rounded border border-transparent text-muted transition-colors hover:bg-surface/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
            }
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          </a>
        );
      })}
    </nav>
  );
}
