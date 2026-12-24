"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";
import { filterPrints } from "@/lib/printFilters";
import type { LanguagePack, ParsedPrint } from "@/lib/types";
import { PrintCard } from "./PrintCard";

export function PrintList({ prints, canEdit, languagePacks }: { prints: ParsedPrint[]; canEdit: boolean; languagePacks: LanguagePack[] }) {
  const { t, lang } = useLocale();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuRoot = useRef<HTMLDivElement>(null);
  const filtered = filterPrints(prints, search, includeArchived);

  useEffect(() => {
    if (!openMenu) return;
    const onPointer = (event: PointerEvent) => {
      if (!menuRoot.current?.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        menuRoot.current?.querySelector<HTMLButtonElement>("[data-menu-trigger]")?.focus();
        setOpenMenu(null);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  async function setArchived(print: ParsedPrint) {
    setBusy(print.id);
    setError("");
    try {
      const response = await fetch(`/api/prints/${print.id}/archive`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: !print.archived }),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(t(body.error ?? "dashboard.archiveError"));
      }
      startTransition(() => router.refresh());
    } catch (error) {
      console.error("Could not update print archive status:", error);
      setError(error instanceof Error ? error.message : t("dashboard.archiveError"));
    } finally {
      setBusy(null);
    }
  }

  async function deletePrint(print: ParsedPrint) {
    if (!window.confirm(t("dashboard.deleteConfirm", { name: print.displayName ?? print.fileName }))) return;
    setBusy(print.id);
    setError("");
    try {
      const response = await fetch(`/api/prints/${print.id}`, { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json();
        const key = body.code === "print_linked_to_order"
          ? "dashboard.deleteOrderConflict"
          : body.error === "products.error.printDeleteConflict"
            ? body.error
            : "dashboard.deleteError";
        setError(t(key));
        return;
      }
      startTransition(() => router.refresh());
    } catch (error) {
      console.error("Could not delete print:", error);
      setError(t("dashboard.deleteError"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 text-sm">
          {t("dashboard.search")}
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
        </label>
        <label className="flex items-center gap-2 py-2 text-sm">
          <input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
          {t("dashboard.includeArchived")}
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {filtered.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-400 dark:border-slate-700 dark:text-slate-500">
          {t(prints.length === 0 ? "dashboard.empty" : "dashboard.noResults")}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {filtered.map((print) => (
            <div key={print.id} className="relative">
              <PrintCard print={print} lang={lang} languagePacks={languagePacks} hasActions={canEdit} />
              {canEdit && <div ref={openMenu === print.id ? menuRoot : undefined} className="absolute right-2 top-2">
                <button type="button" data-menu-trigger disabled={busy !== null || refreshing}
                  aria-label={t("dashboard.actionsNamed", { name: print.displayName ?? print.fileName })}
                  aria-expanded={openMenu === print.id} aria-haspopup="true"
                  onClick={() => setOpenMenu((current) => current === print.id ? null : print.id)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-700">
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5">
                    <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
                  </svg>
                </button>
                {openMenu === print.id && <div role="group" aria-label={t("dashboard.actionsNamed", { name: print.displayName ?? print.fileName })}
                  className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-800">
                  <button type="button" onClick={() => {
                    menuRoot.current?.querySelector<HTMLButtonElement>("[data-menu-trigger]")?.focus();
                    setOpenMenu(null);
                    void setArchived(print);
                  }}
                    className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-700">
                    {t(print.archived ? "dashboard.restore" : "dashboard.archive")}
                  </button>
                  <button type="button" onClick={() => {
                    menuRoot.current?.querySelector<HTMLButtonElement>("[data-menu-trigger]")?.focus();
                    setOpenMenu(null);
                    void deletePrint(print);
                  }}
                    className="block w-full rounded-md px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40">
                    {t("print.delete")}
                  </button>
                </div>}
              </div>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
