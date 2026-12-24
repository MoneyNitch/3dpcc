"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/locale";
import { getIntlLocale } from "@/lib/i18n";
import type { NavigationItem } from "@/lib/navigation";
import type { ActiveNotice } from "@/lib/notifications";
import { localDateKey } from "@/lib/orderFilters";
import { notificationEvent, refreshNotifications } from "@/lib/notificationEvents";

export function NotificationBell({ links, mobile }: { links: NavigationItem[]; mobile?: boolean }) {
  const { t, lang } = useLocale();
  const pathname = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);
  const [notices, setNotices] = useState<ActiveNotice[]>([]);
  const [failed, setFailed] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const enabled = links.some(({ href }) => href === "/orders" || href === "/maintenance" || href === "/accessories");

  useEffect(() => {
    if (!enabled) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    let controller: AbortController | undefined;
    async function refresh() {
      controller?.abort();
      if (document.hidden || (mobile !== undefined && mobile === desktop.matches)) return;
      const request = new AbortController();
      controller = request;
      try {
        const params = new URLSearchParams({ today: localDateKey(new Date()), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        const response = await fetch(`/api/notifications?${params}`, {
          cache: "no-store", signal: request.signal,
        });
        if (!response.ok) throw new Error(`Notifications: ${response.status}`);
        const data: ActiveNotice[] = await response.json();
        if (!request.signal.aborted) {
          setNotices(data);
          setIncomplete(response.headers.get("X-Spool-Alerts") === "incomplete");
          setFailed(false);
        }
      } catch (error) {
        if (request.signal.aborted) return;
        console.error("Could not load notifications", error);
        setFailed(true);
        setIncomplete(false);
        setNotices([]);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener(notificationEvent, refresh);
    desktop.addEventListener("change", refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener(notificationEvent, refresh);
      desktop.removeEventListener("change", refresh);
    };
  }, [enabled, mobile, pathname]);

  if (!enabled) return null;
  const date = new Intl.DateTimeFormat(getIntlLocale(lang), { timeZone: "UTC" });
  return <>
    <button type="button" aria-haspopup="dialog" aria-label={failed ? t("notifications.failed") : t("notifications.count", { count: notices.length })}
      onClick={() => { dialog.current?.showModal(); refreshNotifications(); }}
      className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 9a6 6 0 0 0-12 0c0 5-2 6-3 8h18c-1-2-3-3-3-8ZM10 21h4M12 2v1" />
      </svg>
      {(failed || notices.length > 0) && <span className="absolute -right-1 top-0 min-w-4 rounded-full bg-red-600 px-1 text-center text-xs font-semibold text-white">
        {failed ? "!" : notices.length}
      </span>}
    </button>
    <dialog ref={dialog} aria-label={t("notifications.title")} className="fixed inset-0 m-auto max-h-[80dvh] w-[min(28rem,92vw)] whitespace-normal rounded-xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-black/50 dark:bg-slate-900 dark:text-slate-100">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t("notifications.title")}</h2>
        <button type="button" aria-label={t("modal.close")} className="px-2 text-xl" onClick={() => dialog.current?.close()}>×</button>
      </div>
      {incomplete && <p role="alert" className="mt-3 text-sm text-amber-700 dark:text-amber-400">{t("notifications.spoolsUnavailable")}</p>}
      {failed ? <p role="alert">{t("notifications.failed")}</p> : notices.length === 0
        ? !incomplete && <p className="mt-3 text-sm">{t("notifications.empty")}</p>
        : <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
          {notices.map((item) => {
            const href = item.kind === "schedule" ? `/calendar#job-${encodeURIComponent(item.id)}`
              : item.kind === "order" ? `/orders/${item.id}` : item.kind === "maintenance"
              ? `/maintenance#printer-${encodeURIComponent(item.printerId)}`
              : item.kind === "deadline" ? `/shopping#deadline-${encodeURIComponent(item.id)}`
              : item.kind === "reorder" && item.filament ? `/statistics#spool-${item.id}` : `/accessories#item-${encodeURIComponent(item.id)}`;
            const detail = item.kind === "order" ? t("notifications.order", { date: date.format(new Date(item.date)) })
              : item.kind === "schedule" ? `${item.printer} · ${t(item.blocked ? "calendar.unavailable" : "calendar.late")}`
              : item.kind === "maintenance" ? t("notifications.maintenance", { printer: item.printer })
              : item.kind === "deadline" ? `${t("shopping.orderNow", { date: date.format(new Date(item.date)) })} · ${item.supplier ?? t("shopping.estimated")}`
              : item.kind === "reorder" ? t("notifications.reorder", { days: item.days })
              : t("notifications.stock", { stock: item.stock, minimum: item.minimum });
            return <li key={`${href}:${item.id}`}>
              <Link href={href} prefetch={false} onClick={() => dialog.current?.close()}
                className="block break-words rounded-lg p-3 text-sm hover:bg-slate-100 dark:hover:bg-slate-800">
                <strong>{item.name}</strong>
                <span className="block text-slate-600 dark:text-slate-300">{detail}</span>
              </Link>
            </li>;
          })}
        </ul>}
    </dialog>
  </>;
}
