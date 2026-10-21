import { useSyncExternalStore } from "react";
import type { Currency } from "@/lib/core/money";
type Prefs = { currency: Currency; theme: "system" | "light" | "dark" };
const KEY = "tally.prefs.v3";
const listeners = new Set<() => void>();
let cache: Prefs | null = null;
function read(): Prefs {
  if (cache) return cache;
  try { const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null; cache = raw ? { currency: "INR", theme: "system", ...JSON.parse(raw) } : { currency: "INR", theme: "system" }; }
  catch { cache = { currency: "INR", theme: "system" }; }
  return cache!;
}
export function setPrefs(patch: Partial<Prefs>) {
  cache = { ...read(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode */ }
  applyTheme(cache.theme);
  for (const l of listeners) l();
}
export function applyTheme(theme: Prefs["theme"]) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme);
}
const server: Prefs = { currency: "INR", theme: "system" };
export function usePrefs() {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, read, () => server);
}
