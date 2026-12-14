import { useSyncExternalStore } from "react";
import type { Currency } from "@/lib/core/money";

export type ThemePref = "system" | "light" | "dark" | "oled";
export type Prefs = {
  currency: Currency;
  theme: ThemePref;
  privacyBlur: boolean;
};

export const PREFS_STORAGE_KEY = "tally.prefs.v3";
const listeners = new Set<() => void>();
let cache: Prefs | null = null;

function read(): Prefs {
  if (cache) return cache;
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
    const theme: ThemePref =
      parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "oled"
        ? parsed.theme
        : "system";
    cache = {
      currency: parsed.currency === "USD" ? "USD" : "INR",
      theme,
      privacyBlur: Boolean(parsed.privacyBlur),
    };
  } catch {
    cache = { currency: "INR", theme: "system", privacyBlur: false };
  }
  return cache;
}

export function setPrefs(patch: Partial<Prefs>) {
  cache = { ...read(), ...patch };
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    /* private mode */
  }
  applyTheme(cache.theme);
  applyPrivacyBlur(cache.privacyBlur);
  for (const l of listeners) l();
}

export function applyTheme(theme: ThemePref) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", theme);
  }
}

export function applyPrivacyBlur(enabled: boolean) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("privacy-blur", enabled);
}

const server: Prefs = { currency: "INR", theme: "system", privacyBlur: false };
export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => server,
  );
}
