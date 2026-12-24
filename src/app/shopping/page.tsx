import Link from "next/link";
import { PurchasingPanel } from "@/components/PurchasingPanel";
import { SupplierPerformance } from "@/components/SupplierPerformance";
import { supplierRecommendations } from "@/lib/purchasing";
import { redirect } from "next/navigation";
import { hasPermission } from "@/lib/auth/permissions";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { getSettings, getPurchasing, listAccessoryStockMovements, listMaterialBookings, listOrders } from "@/lib/db";
import { localDateKey } from "@/lib/orderFilters";
import { purchaseDeadlines } from "@/lib/purchaseDeadlines";
import { shoppingPrints } from "@/lib/shoppingPrints";
import type { ExternalSpoolResult } from "@/lib/externalFilaments";
import { loadSpoolResults } from "@/lib/filamentConfig";
import { getIntlLocale, translate } from "@/lib/i18n";
import { requireFeatureEnabled, requireSetupComplete } from "@/lib/setupGuard";
import { needsReservation, shoppingList } from "@/lib/shoppingList";

export const dynamic = "force-dynamic";

export default async function ShoppingPage({ searchParams }: { searchParams: Promise<{ days?: string | string[] }> }) {
  const user = await requirePage("documents.read");
  if (!hasPermission(user, "prints.read", authEnabled()) || !hasPermission(user, "settings.read", authEnabled())) {
    redirect("/access-denied");
  }
  const settings = await getSettings();
  requireSetupComplete(settings);
  requireFeatureEnabled(settings, "orders");
  const { days: selected } = await searchParams;
  const days = selected === "90" ? 90 : selected === "60" ? 60 : 30;
  const [orders, movements, purchasing, bookings] = await Promise.all([
    listOrders(), listAccessoryStockMovements(), getPurchasing(), listMaterialBookings(),
  ]);
  const active = orders.filter(needsReservation);
  const prints = await shoppingPrints(active, settings);
  const lang = settings.general.language;
  const t = (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars, settings.customLanguagePacks);
  const locale = getIntlLocale(lang);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format;
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: settings.general.currency }).format;
  let results: ExternalSpoolResult[] = [];
  const errors: string[] = [];
  try {
    results = await loadSpoolResults();
  } catch (error) {
    console.error("Shopping list could not load filament connections", error);
    errors.push(t("filamentDb.error.config"));
  }
  for (const result of results) {
    if (result.error) errors.push(`${result.provider}: ${t(`filamentDb.error.${result.error}`)}`);
  }
  const plan = shoppingList(orders, prints, settings.accessoryMaterials, movements,
    results.flatMap((result) => result.spools), { days, bookings, purchases: purchasing.orders });
  const { parts, spools, issues } = plan;
  const today = localDateKey(new Date());
  const deadlines = purchaseDeadlines(plan, purchasing, settings.general.currency, today);
  const date = new Intl.DateTimeFormat(locale, { timeZone: "UTC" });
  const purchase = parts.filter((row) => row.packs);
  const shortage = spools.filter((row) => row.short);
  const unknown = [...parts.filter((row) => !row.item), ...spools.filter((row) => row.remaining === null)];
  const total = purchase.reduce((sum, row) => sum + (row.packs ?? 0) * (row.item?.pricePerPack ?? 0), 0);
  const recommend = supplierRecommendations(purchasing, settings.general.currency);
  const unitPrice = new Intl.NumberFormat(locale, {
    style: "currency", currency: settings.general.currency, maximumFractionDigits: 6,
  }).format;
  function recommendation(id: string | null, name: string, quantity: number) {
    const result = recommend(id, name, quantity);
    if (!result) return null;
    return <p className="w-full break-words text-slate-600 dark:text-slate-400">
      {t("buy.recommend")}: <strong>{result.supplier}</strong> · {t("buy.average")}: {unitPrice(result.average)} / {id ? t("extra.unit") : "kg"}
      {money(result.savings) !== money(0) && <span className="font-medium text-emerald-700 dark:text-emerald-400">
        {" · "}{t("buy.savings", { amount: money(result.savings) })}
      </span>}
    </p>;
  }
  const card = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900";
  const rowClass = "flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm";
  const link = "font-medium text-orange-700 hover:underline dark:text-orange-400";
  function reservations(row: (typeof parts)[number] | (typeof spools)[number]) {
    const part = "item" in row;
    const unit = part ? t("extra.unit") : "g";
    const stock = part ? row.item?.stockQuantity : row.remaining;
    return <details className="py-3 text-sm">
      <summary className="cursor-pointer">
        <strong className="break-words">{row.name}</strong>
        <span className="mt-2 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
          <span>{t("settings.stock")}: {stock == null ? "–" : `${number(stock)} ${unit}`}</span>
          <span>{t("shopping.reserved")}: {number(row.reserved)} {unit}</span>
          <span>{t("shopping.projected", { days })}: {number(row.projected)} {unit}</span>
          <span className={row.available !== null && row.available < 0 ? "font-medium text-red-600 dark:text-red-400" : ""}>
            {t("shopping.available")}: {row.available === null ? "–" : `${number(row.available)} ${unit}`}
          </span>
          {part && row.item && <span>{t("accessories.minimumStock")}: {row.item.minimumStock ?? 0} {unit}</span>}
          {row.ordered > 0 && <span>{t("buy.incoming")}: {number(row.ordered)} {unit}</span>}
        </span>
      </summary>
      <ul className="mt-2 space-y-1 pl-4">
        {[...row.orders].map(([id, order]) => <li key={id} className="flex justify-between gap-3">
          <Link className={link} href={`/orders/${id}`}>{order.customer} · {id.slice(0, 8)}</Link>
          <span>{number(order.quantity)} {unit}</span>
        </li>)}
        {part && !row.demand && !row.ordered && <li>{t("shopping.minimumOnly")}</li>}
      </ul>
    </details>;
  }
  return <div className="flex flex-col gap-6">
    <div>
      <h1 className="text-2xl font-semibold">{t("shopping.title")}</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("shopping.help", { count: active.length })}</p>
      <nav aria-label={t("shopping.target")} className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{t("shopping.target")}</span>
        {[30, 60, 90].map((value) => <Link key={value} href={`/shopping?days=${value}`} scroll={false} prefetch={false}
          aria-current={days === value ? "page" : undefined}
          className={`rounded-md px-3 py-2 ${days === value ? "bg-orange-700 text-white" : "border border-slate-300 hover:border-orange-500 dark:border-slate-600"}`}>
          {t("shopping.days", { days: value })}
        </Link>)}
      </nav>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{t("shopping.forecastHelp")}</p>
    </div>
    {errors.map((error) => <p role="alert" key={error} className="text-sm text-red-600 dark:text-red-400">{error}</p>)}
    {issues.size > 0 && <div role="alert" className="text-sm">
      <p>{t("shopping.incomplete")}</p>
      {[...issues].map(([id, customer]) => <Link className={`${link} block`} key={id} href={`/orders/${id}`}>{customer} · {id.slice(0, 8)}</Link>)}
    </div>}
    <section className={card}>
      <h2 className="text-lg font-semibold">{t("shopping.buy")}</h2>
      <ul className="divide-y divide-slate-200 dark:divide-slate-700">
        {purchase.map(({ item, id, name, packs, short }) => item && packs && <li key={id} className={rowClass}>
          <Link className={link} href={`/accessories#item-${encodeURIComponent(id)}`}>{name}</Link>
          <span>{t("shopping.packs", { short: short ?? 0, packs, units: item.unitsPerPack })} · <strong>{money(packs * item.pricePerPack)}</strong></span>
          {recommendation(id, name, packs * item.unitsPerPack)}
        </li>)}
        {shortage.map((row, index) => <li key={index} className={rowClass}>
          <span>{row.name}</span><strong>{number(row.short ?? 0)} g</strong>
          {recommendation(null, row.name, row.short ?? 0)}
        </li>)}
      </ul>
      {purchase.length > 0 && <p className="border-t pt-3 text-right font-semibold">{t("shopping.accessoryCost")}: {money(total)}</p>}
      {!purchase.length && !shortage.length && <p className="mt-2 text-sm">{t("shopping.empty")}</p>}
    </section>
    {deadlines.length > 0 && <section className={card}>
      <h2 className="text-lg font-semibold">{t("shopping.deadlines")}</h2>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("shopping.deadlineHelp")}</p>
      <ul className="divide-y divide-slate-200 dark:divide-slate-700">
        {deadlines.map((entry) => <li key={entry.id} id={`deadline-${entry.id}`}
          className={`${rowClass} scroll-mt-20 target:bg-amber-50 dark:target:bg-amber-950`}>
          <div className="min-w-0 break-words">
            <strong>{entry.name}</strong> · {entry.supplier ?? t("shopping.estimated")}
            <p className="text-slate-600 dark:text-slate-400">{t("shopping.delivery", {
              date: date.format(new Date(entry.needed)), lead: entry.leadDays, buffer: entry.bufferDays,
            })}</p>
          </div>
          <strong className={entry.date <= today ? "text-red-700 dark:text-red-400" : ""}>
            {t(entry.date <= today ? "shopping.orderNow" : "shopping.orderBy", { date: date.format(new Date(entry.date)) })}
          </strong>
        </li>)}
      </ul>
    </section>}
    {unknown.length > 0 && <section className={card}>
      <h2 className="text-lg font-semibold">{t("shopping.unknown")}</h2>
      <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">{t("shopping.unknownHelp")}</p>
      <ul>{unknown.map((row, index) => <li className={rowClass} key={index}>
        <span>{row.name}</span>
        <strong>{number(row.demand)} {"item" in row ? t("extra.unit") : "g"}</strong>
      </li>)}</ul>
    </section>}
    <PurchasingPanel key={`${purchasing.revision}-${days}`} data={purchasing} catalog={settings.accessoryMaterials}
      currency={settings.general.currency} canEdit={hasPermission(user, "settings.write", authEnabled())}
      suggestions={[
        ...purchase.flatMap(({ item, packs }) => item && packs ? [{ accessoryId: item.id, name: item.name,
          units: item.unitsPerPack, quantity: packs, price: item.pricePerPack }] : []),
        ...shortage.map((row) => ({ accessoryId: null, name: row.name, units: 1,
          quantity: row.short ?? 0, price: row.pricePerKg ?? 0 })),
      ]} />
    <SupplierPerformance data={purchasing} today={today} language={lang} packs={settings.customLanguagePacks} />
    <section className={card}>
      <h2 className="text-lg font-semibold">{t("shopping.reservations")}</h2>
      <p className="my-2 text-sm text-slate-600 dark:text-slate-400">{t("shopping.rules")}</p>
      <div className="divide-y divide-slate-200 dark:divide-slate-700">
        {parts.map((part) => <div key={part.id}>{reservations(part)}</div>)}
        {spools.map((spool, index) => <div key={index}>{reservations(spool)}</div>)}
      </div>
      {!parts.length && !spools.length && <p className="text-sm">{t("shopping.none")}</p>}
    </section>
  </div>;
}
