import { Suspense } from "react";
import { getPrintCostInputs, getSettings, listAccessoryStockMovements, listMaterialBookings, listOrders, listPrints } from "@/lib/db";
import { InventoryStatistics } from "@/components/InventoryStatistics";
import { inventoryStatistics } from "@/lib/inventoryStatistics";
import { loadSpoolResults } from "@/lib/filamentConfig";
import type { ExternalSpoolResult } from "@/lib/externalFilaments";
import type { AccessoryStockMovement, AppSettings, MaterialBooking } from "@/lib/types";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { hasPermission } from "@/lib/auth/permissions";
import { PurchaseStatistics } from "@/components/PurchaseStatistics";
import { getIntlLocale, translate } from "@/lib/i18n";
import { calculatePrintStatistics, printerEconomics, productionRecords } from "@/lib/statistics";
import { localDateKey } from "@/lib/orderFilters";
import { requireSetupComplete } from "@/lib/setupGuard";
import { ProductionStatistics } from "@/components/ProductionStatistics";

export const dynamic = "force-dynamic";

async function LiveInventory({ settings, movements, bookings }: {
  settings: AppSettings; movements: AccessoryStockMovement[]; bookings: MaterialBooking[];
}) {
  const t = (key: string) => translate(settings.general.language, key, {}, settings.customLanguagePacks);
  const errors: string[] = [];
  let results: ExternalSpoolResult[] = [];
  try {
    results = await loadSpoolResults();
  } catch (error) {
    console.error("Inventory statistics could not load filament connections", error);
    errors.push(t("filamentDb.error.config"));
  }
  for (const result of results) {
    if (result.error) errors.push(`${result.provider}: ${t(`filamentDb.error.${result.error}`)}`);
  }
  const report = inventoryStatistics(settings.accessoryMaterials, results.flatMap((result) => result.spools),
    movements, bookings, new Date());
  return <InventoryStatistics report={report} errors={errors} />;
}

function formatPrintTime(seconds: number, language: string, t: (key: string) => string) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return t("stats.duration")
    .replace("{hours}", new Intl.NumberFormat(language).format(hours))
    .replace("{minutes}", new Intl.NumberFormat(language).format(minutes));
}

export default async function StatisticsPage() {
  const user = await requirePage("documents.read");
  const [settings, orders, prints] = await Promise.all([getSettings(), listOrders(), listPrints()]);
  requireSetupComplete(settings);
  const inventory = hasPermission(user, "prints.read", authEnabled()) && hasPermission(user, "settings.read", authEnabled())
    ? await Promise.all([listAccessoryStockMovements(), listMaterialBookings()]) : null;

  const statistics = calculatePrintStatistics(
    await Promise.all(prints.map(async (print) => ({
      print,
      costInputs: await getPrintCostInputs(print.id),
    }))),
    orders,
    settings
  );
  const lang = settings.general.language;
  const t = (key: string, vars?: Record<string, number | string>) => translate(lang, key, vars, settings.customLanguagePacks);
  const economics = printerEconomics(orders, prints, settings);
  const money = new Intl.NumberFormat(getIntlLocale(lang), { style: "currency", currency: settings.general.currency }).format;
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const maxMaterialGrams = statistics.materials[0]?.grams ?? 0;
  const cards = [
    {
      label: t("stats.income"),
      value: statistics.completedOrderValues.map(({ currency, value }) =>
        new Intl.NumberFormat(lang, { style: "currency", currency }).format(value)).join(" / "),
      detail: t("stats.incomeDetail"),
    },
    { label: t("stats.prints"), value: number.format(statistics.printCount), detail: t("stats.printsDetail") },
    { label: t("stats.printTime"), value: formatPrintTime(statistics.printTimeSeconds, lang, t), detail: t("stats.printTimeDetail") },
    { label: t("stats.material"), value: `${number.format(statistics.materialGrams)} g`, detail: t("stats.materialDetail") },
  ];

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{t("stats.title")}</h1>
        <p className="mt-1 text-slate-500 dark:text-slate-400">{t("stats.subtitle")}</p>
      </div>

      <section aria-label={t("stats.overview")} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <article key={card.label} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
            <h2 className="text-sm font-medium text-slate-500 dark:text-slate-400">{card.label}</h2>
            <p className="mt-2 text-2xl font-medium tabular-nums text-slate-900 dark:text-slate-100">{card.value}</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{card.detail}</p>
          </article>
        ))}
      </section>

      <ProductionStatistics records={productionRecords(orders)} today={localDateKey(new Date())} />

      {inventory && settings.features.orders && <PurchaseStatistics language={lang} packs={settings.customLanguagePacks}
        movements={inventory[0]} bookings={inventory[1]} />}
      {inventory && <Suspense fallback={<p>{t("stats.loadingStock")}</p>}>
        <LiveInventory settings={settings} movements={inventory[0]} bookings={inventory[1]} />
      </Suspense>}

      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold">{t("stats.printers")}</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t("stats.printerBasis")}</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {economics.printers.map(({ printer, count, revenue, profit, depreciation, recovered, remaining, ordersLeft, missingTime }) => {
            const progress = ordersLeft === 0 ? 100 : printer.purchasePrice > 0 ? Math.max(0, 100 * recovered / printer.purchasePrice) : 0;
            return (
              <article key={printer.id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="break-words font-semibold">{printer.name}</h3>
                  <span className="text-sm">{t("stats.orderCount", { count })}</span>
                </div>
                <dl className="mt-4 space-y-1 text-sm tabular-nums">
                  {([
                    ["settings.purchasePrice", printer.purchasePrice],
                    ["stats.netRevenue", revenue],
                    ["stats.actualProfit", profit],
                    ["stats.depreciation", depreciation],
                    ["stats.recovered", recovered],
                  ] as const).map(([key, value]) => (
                    <div key={key} className="flex justify-between gap-2">
                      <dt>{t(key)}</dt>
                      <dd className={value < 0 ? "text-red-600 dark:text-red-400" : ""}>{money(value)}</dd>
                    </div>
                  ))}
                </dl>
                {printer.purchasePrice > 0 && <>
                  <div className="mt-4 flex flex-wrap justify-between gap-2 text-sm font-medium">
                    <span>{t("stats.payback")} · {number.format(Math.floor(progress * 10) / 10)} %</span>
                    <span>{t("stats.remaining", { value: money(remaining) })}</span>
                  </div>
                  <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div className={`h-full ${ordersLeft === 0 ? "bg-emerald-600" : "bg-orange-500"}`} style={{ width: `${progress}%` }} />
                  </div>
                </>}
                <p className="mt-3 text-sm font-medium">
                  {!printer.purchasePrice ? t("stats.noPrice") : !count ? t("stats.noPrinterOrders")
                    : ordersLeft === 0 ? t("stats.paidBack") : ordersLeft === null ? t("stats.noForecast")
                    : t("stats.ordersLeft", { count: number.format(ordersLeft) })}
                </p>
                {missingTime > 0 && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">
                  {t("stats.missingTime", { count: missingTime })}
                </p>}
              </article>
            );
          })}
        </div>
        {(economics.unassigned > 0 || economics.foreignCurrency > 0) && <p className="text-sm text-slate-500 dark:text-slate-400">
          {t("stats.excluded", { unassigned: economics.unassigned, foreign: economics.foreignCurrency })}
        </p>}
        <details className="text-sm text-slate-600 dark:text-slate-300">
          <summary className="cursor-pointer font-medium">{t("stats.paybackMethod")}</summary>
          <p className="mt-2">{t("stats.paybackHelp")}</p>
        </details>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t("stats.materialBreakdown")}</h2>
        {statistics.materials.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">{t("stats.empty")}</p>
        ) : (
          <ul className="mt-4 flex flex-col gap-4">
            {statistics.materials.map((material) => (
              <li key={material.type}>
                <div className="flex justify-between gap-4 text-sm">
                  <span className="font-medium text-slate-700 dark:text-slate-200">{material.type}</span>
                  <span className="text-slate-600 dark:text-slate-300">{number.format(material.grams)} g</span>
                </div>
                <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-orange-500"
                    style={{ width: `${maxMaterialGrams > 0 ? (material.grams / maxMaterialGrams) * 100 : 0}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-sm text-slate-500 dark:text-slate-400">{t("stats.note")}</p>
    </div>
  );
}
