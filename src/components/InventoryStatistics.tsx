"use client";

import { useState } from "react";
import type { inventoryStatistics } from "@/lib/inventoryStatistics";
import { getIntlLocale } from "@/lib/i18n";
import { useLocale } from "@/lib/locale";

export function InventoryStatistics({ report, errors }: {
  report: ReturnType<typeof inventoryStatistics>; errors: string[];
}) {
  const { t, lang, money } = useLocale();
  const [period, setPeriod] = useState(90);
  const number = new Intl.NumberFormat(getIntlLocale(lang), { maximumFractionDigits: 3 }).format;
  const partial = report.unknown > 0 || errors.length > 0;
  const rows = report.rows.map((item) => ({ ...item, forecast: item.forecasts.find((entry) => entry.days === period) }))
    .sort((a, b) => (a.forecast?.remaining ?? Infinity) - (b.forecast?.remaining ?? Infinity));
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{t("stats.inventory")}</h2>
      <select className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
        aria-label={t("stats.usageWindow")} value={period} onChange={(event) => setPeriod(Number(event.target.value))}>
        {[30, 90, 365].map((days) => <option key={days} value={days}>{t("stats.usageDays", { days })}</option>)}
      </select>
    </div>
    <p className="text-sm text-slate-600 dark:text-slate-400">{t("stats.inventoryHelp")}</p>
    {errors.map((error) => <p key={error} role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>)}
    {report.unknown > 0 && <p className="text-sm text-amber-700 dark:text-amber-400">{t("stats.unvalued", { count: report.unknown })}</p>}
    {rows.length === 0 ? <p>{t("stats.noInventory")}</p> :
      <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm tabular-nums shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-4 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <strong className="text-lg">{t(partial ? "stats.knownValue" : "stats.stockValue")}: {money(report.accessories + report.filament)}</strong>
          <span>{t("stats.partValue")}: {money(report.accessories)}</span>
          <span>Filament: {report.rows.some((item) => item.filament && item.value !== null) ? money(report.filament) : "–"}</span>
        </div>
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-right">
            <thead className="sticky top-0 bg-white dark:bg-slate-900"><tr>
              <th className="pb-2 text-left">{t("stats.purchaseMaterial")}</th>
              {["settings.stock", "stats.stockValue", "stats.bookedUsage", "stats.coverageDays"].map((key) =>
                <th className="pb-2 pl-4" key={key}>{t(key)}</th>)}
            </tr></thead>
            <tbody>{rows.map(({ id, name, stock, value, filament, forecast }) => {
              const unit = filament ? "g" : t("stats.pieces");
              const days = forecast?.remaining;
              return <tr key={`${filament}:${id}`} id={filament ? `spool-${id}` : undefined}
                className="scroll-mt-16 border-t target:bg-amber-50 dark:border-slate-700 dark:target:bg-amber-950">
                <th scope="row" className="py-2 text-left font-medium">{name}</th>
                <td className="whitespace-nowrap pl-4">{stock === null ? "–" : `${number(stock)} ${unit}`}</td>
                <td className="whitespace-nowrap pl-4">{value === null ? "–" : money(value)}</td>
                <td className="whitespace-nowrap pl-4">{forecast && `${number(forecast.used)} ${unit}`}</td>
                <td className="whitespace-nowrap pl-4">{days == null ? "–" : days > 0 && days < 1 ? "< 1" : number(Math.floor(days))}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div>}
  </section>;
}
