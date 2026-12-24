"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";
import { useSoftwareUpdate } from "@/lib/softwareUpdateContext";
import { AppIcon } from "./AppIcon";
import { LayoutSwitcher } from "./AppShell";
import { ThemeToggle } from "./ThemeToggle";
import type { Theme } from "@/lib/types";
import packageJson from "../../package.json";

export function UserMenuVersion({ showSettings, onNavigate }: {
  showSettings: boolean;
  onNavigate: () => void;
}) {
  const { t } = useLocale();
  const { update } = useSoftwareUpdate();
  const available = update?.status === "available" && update.version;
  return (
    <div className="mt-1 border-t border-slate-200 px-4 py-3 text-xs dark:border-slate-700">
      <p className="text-slate-500 dark:text-slate-400">{t("settings.version")}: {packageJson.version}</p>
      {available && (showSettings ? (
        <Link href="/settings?tab=software" prefetch={false} onClick={onNavigate}
          className="mt-2 block font-medium text-orange-700 hover:underline dark:text-orange-300">
          {t("software.update.available", { version: update.version ?? "" })}
        </Link>
      ) : (
        <p role="status" className="mt-2 font-medium text-orange-700 dark:text-orange-300">
          {t("software.update.available", { version: update.version ?? "" })}
        </p>
      ))}
    </div>
  );
}

export function UserMenu({
  username,
  showSettings,
  showStatistics,
  showApi,
  sidebar = false,
  theme,
  onNavigate,
}: {
  username: string;
  showSettings: boolean;
  showStatistics: boolean;
  showApi: boolean;
  sidebar?: boolean;
  theme?: Theme;
  onNavigate?: () => void;
}) {
  const router = useRouter();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);

  function closeForNavigation() {
    setOpen(false);
    onNavigate?.();
  }

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || sidebar || !trigger.current || !popup.current) return;
    const button = trigger.current;
    const panel = popup.current;
    function positionPopup() {
      const bounds = button.getBoundingClientRect();
      const width = panel.offsetWidth;
      const below = Math.max(0, window.innerHeight - bounds.bottom - 16);
      const above = Math.max(0, bounds.top - 16);
      const placeAbove = below < panel.scrollHeight && above > below;
      const available = placeAbove ? above : below;
      panel.style.maxHeight = `${available}px`;
      const height = Math.min(panel.scrollHeight, available);
      panel.style.left = `${Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8))}px`;
      panel.style.top = `${placeAbove ? bounds.top - height - 8 : bounds.bottom + 8}px`;
      panel.style.visibility = "visible";
    }
    positionPopup();
    window.addEventListener("resize", positionPopup);
    window.addEventListener("scroll", positionPopup, true);
    return () => {
      window.removeEventListener("resize", positionPopup);
      window.removeEventListener("scroll", positionPopup, true);
    };
  }, [open, sidebar]);

  async function logout() {
    setBusy(true); setError(false);
    try {
      const response = await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "logout" }) });
      if (!response.ok) throw new Error(`Logout failed (${response.status}).`);
      closeForNavigation();
      router.replace("/login"); router.refresh();
    } catch (error) { console.error("Logout failed:", error); setError(true); }
    finally { setBusy(false); }
  }

  const itemClass = "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-700";
  const initial = Array.from(username.trim())[0]?.toLocaleUpperCase() ?? "";
  return (
    <div ref={root} className="relative min-w-0" onKeyDown={(event) => {
      if (open && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-label={t("auth.userMenu")}
        onClick={() => setOpen((value) => !value)}
        className={sidebar
          ? "flex w-full min-w-0 items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-left text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          : "flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white"}
      >
        {sidebar && <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-sm font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200">{initial}</span>}
        <span className={sidebar ? "min-w-0 flex-1" : "max-w-36 truncate"}>
          <span className="block truncate text-sm font-medium">{username}</span>
          {sidebar && <span className="block text-xs text-slate-500 dark:text-slate-400">{t("auth.profile")}</span>}
        </span>
        <AppIcon name="chevronDown" size={16} className={`shrink-0 transition-transform ${open !== sidebar ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div ref={popup} role="group" aria-label={t("auth.userMenu")} className={`z-50 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800 ${sidebar ? "absolute bottom-full left-0 mb-2 max-h-[calc(100dvh-6rem)] w-full" : "invisible fixed w-64 max-w-[calc(100vw-1rem)]"}`}>
          <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-700">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t("auth.profile")}</p>
            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">{username}</p>
          </div>
          <div className="space-y-1 p-2">
          {showSettings && <Link href="/settings" onClick={closeForNavigation} className={itemClass}><AppIcon name="settings" size={18} />{t("nav.settings")}</Link>}
          {showStatistics && <Link href="/statistics" onClick={closeForNavigation} className={itemClass}><AppIcon name="chart" size={18} />{t("nav.statistics")}</Link>}
          {showApi && (
            <Link
              href="/api/v1/docs"
              prefetch={false}
              target="_blank"
              rel="noopener noreferrer"
              onClick={closeForNavigation}
              className={itemClass}
            >
              <AppIcon name="code" size={18} />{t("nav.api")}
            </Link>
          )}
          <Link href="/account" onClick={closeForNavigation} className={itemClass}><AppIcon name="account" size={18} />{t("auth.changePassword")}</Link>
          </div>
          <div className="space-y-3 border-t border-slate-200 px-4 py-3 dark:border-slate-700">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t("auth.appearance")}</p>
            <LayoutSwitcher stretch />
            {sidebar && <div className="flex items-center justify-between gap-2 text-sm text-slate-600 dark:text-slate-300">
              <span>{t("theme.label")}</span><ThemeToggle initialTheme={theme} />
            </div>}
          </div>
          <div className="border-t border-slate-200 p-2 dark:border-slate-700">
            <button type="button" disabled={busy} onClick={() => void logout()} className={`${itemClass} text-red-600 dark:text-red-400`}><AppIcon name="logout" size={18} />{t("auth.logout")}</button>
            {error && <p role="alert" className="px-3 py-2 text-xs text-red-600 dark:text-red-400">{t("auth.error.serverError")}</p>}
          </div>
          <UserMenuVersion showSettings={showSettings} onNavigate={closeForNavigation} />
        </div>
      )}
    </div>
  );
}
