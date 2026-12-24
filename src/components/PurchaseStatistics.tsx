import { getPurchasing } from "@/lib/db";
import { getIntlLocale, translate } from "@/lib/i18n";
import { purchaseStatistics } from "@/lib/purchaseStatistics";
import type { AccessoryStockMovement, Currency, Language, LanguagePack, MaterialBooking } from "@/lib/types";

export async function PurchaseStatistics({ language, packs, movements, bookings }: {
  language: Language; packs: LanguagePack[]; movements: AccessoryStockMovement[]; bookings: MaterialBooking[];
}) {
  const data = await getPurchasing();
  const { overall, months } = purchaseStatistics(data.orders, movements, bookings);
  const t = (key: string) => translate(language, key, {}, packs);
  const locale = getIntlLocale(language);
  const month = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format;
  const money = (currency: Currency) => new Intl.NumberFormat(locale, { style: "currency", currency }).format;
  function breakdown(entry: typeof overall) {
    return <div className="grid gap-4 py-3 text-sm tabular-nums lg:grid-cols-2">
      <div className="space-y-4">
        {[...entry.spending].map(([currency, costs]) => {
          const format = money(currency);
          return <div key={currency}>
            <h3 className="font-semibold">{t("buy.total")} · {format(costs.goods + costs.shipping)}</h3>
            <p className="text-slate-600 dark:text-slate-400">{t("buy.goods")}: {format(costs.goods)} · {t("buy.shipping")}: {format(costs.shipping)}</p>
            <h4 className="mb-1 mt-3 font-medium">{t("stats.supplierSpend")} ({currency})</h4>
            <dl>{[...costs.suppliers].sort(([, a], [, b]) => b.total - a.total).map(([id, supplier]) =>
              <div key={id} className="flex justify-between gap-3 py-1">
                <dt className="min-w-0 break-words">{supplier.name}</dt><dd>{format(supplier.total)}</dd>
              </div>)}</dl>
          </div>;
        })}
        {!entry.spending.size && <p>{t("stats.noReceipts")}</p>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right">
          <thead><tr><th className="text-left">{t("stats.purchaseMaterial")}</th>
            <th className="pl-3">{t("buy.received")}</th><th className="pl-3">{t("stats.bookedUsage")}</th></tr></thead>
          <tbody>{[...entry.materials].sort(([, a], [, b]) => a.name.localeCompare(b.name, locale)).map(([id, item]) => {
            const unit = item.filament ? "g" : t("stats.pieces");
            return <tr key={id} className="border-t dark:border-slate-700">
              <th scope="row" className="py-2 text-left font-normal">{item.name}</th>
              <td className="whitespace-nowrap pl-3">{number(item.received)} {unit}</td>
              <td className="whitespace-nowrap pl-3">{number(item.used)} {unit}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </div>;
  }
  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">{t("stats.purchases")}</h2>
    <p className="text-sm text-slate-500 dark:text-slate-400">{t("stats.purchaseBasis")}</p>
    <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white px-5 shadow-sm dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
      {!months.length && <p className="py-4 text-sm">{t("stats.noPurchases")}</p>}
      {months.length > 0 && <details open className="py-3">
        <summary className="cursor-pointer font-semibold">{t("stats.purchaseAll")}</summary>
        {breakdown(overall)}
      </details>}
      {months.map(([key, entry]) => <details key={key} className="py-3">
        <summary className="cursor-pointer font-medium">
          {month.format(new Date(`${key}-01T12:00:00`))}
          {[...entry.spending].map(([currency, costs]) => <span key={currency} className="ml-3 inline-block text-sm tabular-nums">
            {money(currency)(costs.goods + costs.shipping)} · {t("buy.shipping")}: {money(currency)(costs.shipping)}
          </span>)}
        </summary>
        {breakdown(entry)}
      </details>)}
    </div>
  </section>;
}
