import { getIntlLocale, translate } from "@/lib/i18n";
import type { Purchasing } from "@/lib/purchasing";
import { supplierPerformance } from "@/lib/supplierPerformance";
import type { Language, LanguagePack } from "@/lib/types";

export function SupplierPerformance({ data, today, language, packs }: {
  data: Purchasing; today: string; language: Language; packs: LanguagePack[];
}) {
  const rows = supplierPerformance(data, today);
  if (!rows.length) return null;
  const t = (key: string, vars?: Record<string, number | string>) => translate(language, key, vars, packs);
  const locale = getIntlLocale(language);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format;
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format;
  const days = (value: number | null) => value === null ? "–" : t(value === 1 ? "buy.oneDay" : "shopping.days", { days: number(value) });
  return <details className="rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-900">
    <summary className="cursor-pointer text-lg font-semibold">{t("buy.performance")}</summary>
    <p className="my-3 text-slate-600 dark:text-slate-400">{t("buy.performanceHelp")}</p>
    <div className="grid gap-4 lg:grid-cols-2">
      {rows.map((row) => <article key={row.id} className="min-w-0 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
        <h3 className="break-words text-base font-semibold">{row.name}</h3>
        <dl className="mt-3 space-y-2 tabular-nums">
          {([
            ["buy.punctuality", row.punctuality === null ? "–" : `${percent(row.punctuality)} (${row.onTime}/${row.completed})`],
            ["buy.deliveryAverage", days(row.averageDays)],
            ["buy.lateCount", row.completed - row.onTime],
            ["buy.delayAverage", days(row.averageDelay)],
            ["buy.splitCount", row.completed ? `${row.split} / ${row.completed}` : "–"],
            ["buy.openCount", row.open],
            ["buy.partialCount", row.partial],
            ["buy.overdueCount", row.overdue],
          ] as const).map(([key, value]) => <div key={key} className="flex justify-between gap-3">
            <dt>{t(key)}</dt>
            <dd className={key === "buy.overdueCount" && row.overdue ? "font-semibold text-red-700 dark:text-red-400" : "font-medium"}>{value}</dd>
          </div>)}
        </dl>
        {row.prices.length > 0 && <details className="mt-4 border-t pt-3 dark:border-slate-700">
          <summary className="cursor-pointer font-medium">{t("buy.analysis")} ({row.prices.length})</summary>
          <div className="overflow-x-auto">
            <table className="mt-2 w-full text-right tabular-nums">
              <thead><tr><th className="text-left">{t("buy.material")}</th>
                <th className="pl-3">{t("buy.average")}</th><th className="pl-3">{t("buy.latest")}</th></tr></thead>
              <tbody>{row.prices.map((price, index) => {
                const money = new Intl.NumberFormat(locale, { style: "currency", currency: price.currency, maximumFractionDigits: 6 }).format;
                return <tr key={index} className="border-t dark:border-slate-700">
                  <th scope="row" className="py-2 text-left font-normal">{price.name} · {price.currency} / {price.filament ? "kg" : t("extra.unit")}</th>
                  <td className="pl-3">{money(price.average)}</td><td className="pl-3">{money(price.latest)}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </details>}
      </article>)}
    </div>
  </details>;
}
