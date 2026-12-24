"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useLocale } from "@/lib/locale";
import type { LayoutMode } from "@/lib/layoutMode";

const LayoutContext = createContext<{ mode: LayoutMode; setMode: (mode: LayoutMode) => void } | null>(null);

export function AppShell({ initialLayout, classicHeader, sidebar, children }: {
  initialLayout: LayoutMode;
  classicHeader: ReactNode;
  sidebar: ReactNode;
  children: ReactNode;
}) {
  const [mode, setMode] = useState(initialLayout);
  return <LayoutContext.Provider value={{ mode, setMode }}>
    <div className={mode === "classic" ? "flex min-h-screen flex-col" : "min-h-screen lg:grid lg:grid-cols-[256px_minmax(0,1fr)]"}>
      <div>{mode === "classic" ? classicHeader : sidebar}</div>
      <main id="main-content" className="mx-auto w-full max-w-[1536px] flex-1 px-4 py-8 sm:px-6 lg:px-8">{children}</main>
    </div>
  </LayoutContext.Provider>;
}

export function LayoutSwitcher({ stretch = false }: { stretch?: boolean }) {
  const layout = useContext(LayoutContext);
  const { t } = useLocale();
  const [error, setError] = useState(false);
  if (!layout) throw new Error("LayoutSwitcher must be used inside AppShell");
  const { mode: currentMode, setMode } = layout;

  function changeLayout(mode: LayoutMode) {
    try {
      document.cookie = `pcc-layout=${mode}; path=/; max-age=31536000; SameSite=Lax`;
      if (!document.cookie.split(";").some((cookie) => cookie.trim() === `pcc-layout=${mode}`)) throw new Error("Layout cookie was not saved");
      setError(false);
      setMode(mode);
    } catch (error) {
      console.error("Could not save layout preference:", error);
      setError(true);
    }
  }

  return <div className="min-w-0">
    <label className={`flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300 ${stretch ? "justify-between" : ""}`}>
      <span>{t("layout.label")}</span>
      <select value={currentMode} onChange={(event) => {
        if (event.target.value === "sidebar" || event.target.value === "classic") changeLayout(event.target.value);
      }} className="max-w-36 rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600">
        <option value="sidebar">{t("layout.sidebar")}</option>
        <option value="classic">{t("layout.classic")}</option>
      </select>
    </label>
    {error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{t("layout.saveError")}</p>}
  </div>;
}
