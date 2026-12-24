"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/locale";
import { isNavigationActive, type NavigationItem } from "@/lib/navigation";
import type { Theme } from "@/lib/types";
import { AppIcon } from "./AppIcon";
import { LayoutSwitcher } from "./AppShell";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";
import { NotificationBell } from "./NotificationBell";

type SidebarProps = {
  links: NavigationItem[];
  theme: Theme;
  username: string | null;
};

function SidebarContent({ links, theme, username, onNavigate, mobile = false }: SidebarProps & {
  onNavigate?: () => void;
  mobile?: boolean;
}) {
  const { t } = useLocale();
  const pathname = usePathname();
  const primary = links.filter((link) => !link.secondary);
  const secondary = links.filter((link) => link.secondary);
  const has = (href: string) => links.some((link) => link.href === href);
  function renderLinks(items: NavigationItem[]) {
    return items.map((link) => {
      const active = isNavigationActive(pathname, link.href);
      return <Link key={link.href} href={link.href} onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        {...(link.external ? { prefetch: false, target: "_blank", rel: "noopener noreferrer" } : {})}
        className={`flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
          active
            ? "bg-slate-100 font-medium text-slate-900 dark:bg-slate-800 dark:text-slate-100"
            : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        }`}>
        <AppIcon name={link.icon} size={18} />
        <span className="min-w-0 flex-1 break-words">{t(link.label)}</span>
        {active && <span aria-hidden="true" className="h-4 w-1 rounded-sm bg-orange-500" />}
      </Link>;
    });
  }
  return <div className="flex h-full min-h-0 flex-col">
    <div className="border-b border-slate-200 px-4 py-4 dark:border-slate-700">
      <div className="flex items-center justify-between gap-2">
        <Link href="/" onClick={onNavigate} className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
          <span aria-hidden="true" className="h-5 w-1 rounded-sm bg-orange-500" />3D-PCC
        </Link>
        {!mobile && <NotificationBell links={links} mobile={false} />}
        {mobile && <button type="button" onClick={onNavigate} aria-label={t("layout.closeNavigation")}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">×</button>}
      </div>
      <p className="mt-1 pl-3 text-xs text-slate-500 dark:text-slate-400">{t("layout.productDescription")}</p>
    </div>
    <nav aria-label={t("layout.navigation")} className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
      <div className="space-y-1">{renderLinks(primary)}</div>
      {secondary.length > 0 && <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-700">
        <p className="px-3 pb-2 text-xs text-slate-500 dark:text-slate-400">{t("layout.application")}</p>
        <div className="space-y-1">{renderLinks(secondary)}</div>
      </div>}
    </nav>
    <div className="relative z-10 border-t border-slate-200 p-3 dark:border-slate-700">
      {username ? <UserMenu username={username} showSettings={has("/settings")} showStatistics={has("/statistics")}
        showApi={has("/api/v1/docs")} sidebar theme={theme} onNavigate={onNavigate} /> : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <LayoutSwitcher />
          <ThemeToggle initialTheme={theme} />
        </div>
      )}
    </div>
  </div>;
}

export function Sidebar(props: SidebarProps) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open || !dialog.current) return;
    const element = dialog.current;
    const previousOverflow = document.body.style.overflow;
    element.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      element.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onChange = () => { if (desktop.matches) setOpen(false); };
    desktop.addEventListener("change", onChange);
    return () => desktop.removeEventListener("change", onChange);
  }, []);

  return <>
    <aside className="sticky top-0 hidden h-dvh border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:block">
      <SidebarContent {...props} />
    </aside>
    <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 lg:hidden">
      <Link href="/" className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className="h-4 w-1 rounded-sm bg-orange-500" />3D-PCC</Link>
      <div className="ml-auto mr-2"><NotificationBell links={props.links} mobile /></div>
      <button type="button" aria-label={t("layout.openNavigation")} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen(true)}
        className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
    </header>
    <dialog ref={dialog} aria-label={t("layout.navigation")} onCancel={(event) => { event.preventDefault(); setOpen(false); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); } }}
      className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-72 max-w-[calc(100vw-2rem)] overflow-hidden border-0 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/50 dark:bg-slate-900 dark:text-slate-100">
      {open && <SidebarContent {...props} mobile onNavigate={() => setOpen(false)} />}
    </dialog>
  </>;
}
