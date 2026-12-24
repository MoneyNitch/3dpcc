"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/lib/locale";
import { AppIcon } from "./AppIcon";

type Theme = "light" | "dark";
const themeChangeEvent = "3dpcc:theme-change";

function applyTheme(theme: Theme) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.cookie = `theme=${theme}; path=/; max-age=31536000`;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem("theme", theme);
  }
  window.dispatchEvent(new Event(themeChangeEvent));
}

function getInitialTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function ThemeToggle({ initialTheme }: { initialTheme?: Theme }) {
  const { t } = useLocale();
  const [theme, setTheme] = useState<Theme>(() => typeof document === "undefined" ? initialTheme ?? "light" : getInitialTheme());

  useEffect(() => {
    const syncTheme = () => setTheme(getInitialTheme());
    window.addEventListener(themeChangeEvent, syncTheme);
    return () => window.removeEventListener(themeChangeEvent, syncTheme);
  }, []);

  return (
    <button
      onClick={() => {
        const next: Theme = theme === "dark" ? "light" : "dark";
        applyTheme(next);
        setTheme(next);
      }}
      aria-label={theme === "dark" ? t("theme.toLight") : t("theme.toDark")}
      title={theme === "dark" ? t("theme.toLight") : t("theme.toDark")}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
    >
      <AppIcon name={theme === "dark" ? "sun" : "moon"} size={18} />
    </button>
  );
}
