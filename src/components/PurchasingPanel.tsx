"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";
import { getIntlLocale } from "@/lib/i18n";
import { refreshNotifications } from "@/lib/notificationEvents";
import { comparePurchases, compareSuppliers, defaultDelivery, outstanding, purchasePriceHistory, purchaseTotals, splitPurchases, type PurchaseAction, type PurchaseLine, type Purchasing } from "@/lib/purchasing";
import type { AccessoryMaterial, Currency } from "@/lib/types";

const field = "block w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-600 dark:bg-slate-900";
const button = "rounded-md border border-slate-300 px-3 py-1.5 hover:border-orange-500 disabled:opacity-50 dark:border-slate-600";
const primary = "rounded-md bg-orange-700 px-3 py-2 font-medium text-white hover:bg-orange-800 disabled:opacity-50";
const row = "flex flex-wrap items-end gap-2";
const card = "rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-900";

export function PurchasePrices({ orders }: { orders: Purchasing["orders"] }) {
  const { t, lang } = useLocale();
  const histories = useMemo(() => purchasePriceHistory(orders), [orders]);
  const [selected, setSelected] = useState("");
  const history = histories.find((entry) => entry.key === selected) ?? histories[0];
  if (!history) return null;
  const locale = getIntlLocale(lang);
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: history.currency, maximumFractionDigits: 6 }).format;
  const date = new Intl.DateTimeFormat(locale).format;
  const suppliers = compareSuppliers(history.prices);
  const maximum = history.prices.reduce((max, point) => Math.max(max, point.price), 0);
  const unit = history.filament ? "kg" : t("extra.unit");
  const quantityUnit = history.filament ? "g" : unit;
  const latest = history.prices[0];
  const previous = history.prices[1];
  const change = previous && previous.price > 0 ? new Intl.NumberFormat(locale, {
    style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero",
  }).format((latest.price - previous.price) / previous.price) : null;
  return <details className={card}>
    <summary className="cursor-pointer text-lg font-semibold">{t("buy.analysis")}</summary>
    <p className="my-3 text-slate-600 dark:text-slate-400">{t("buy.analysisHelp")}</p>
    <label>{t("buy.material")}
      <select className={`${field} mt-1`} value={history.key} onChange={(event) => setSelected(event.target.value)}>
        {histories.map((entry) => <option key={entry.key} value={entry.key}>
          {entry.name} · {entry.currency} / {entry.filament ? "kg" : t("extra.unit")}
        </option>)}
      </select>
    </label>
    <div className="my-4 flex flex-wrap gap-x-8 gap-y-2 tabular-nums">
      <p>{t("buy.latest")}: <strong>{money(latest.price)} / {unit}</strong></p>
      {change !== null && <p>{t("buy.change")}: <strong>{change}</strong></p>}
    </div>
    <h3 className="font-semibold">{t("buy.compare")} · {history.currency} / {unit}</h3>
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-right tabular-nums">
        <thead><tr className="text-slate-600 dark:text-slate-400">
          <th className="py-2 text-left">{t("buy.supplier")}</th>
          <th className="pl-4">{t("buy.received")}</th><th className="pl-4">{t("buy.average")}</th>
          <th className="pl-4">{t("buy.lowest")}</th><th className="pl-4">{t("buy.latest")}</th>
        </tr></thead>
        <tbody>{suppliers.map(({ latest, lowest, average, quantity }) =>
          <tr key={latest.supplierId} className="border-t dark:border-slate-700">
            <th scope="row" className="py-2 text-left font-medium">{latest.supplier}</th>
            <td className="pl-4">{quantity.toLocaleString(locale)} {quantityUnit}</td>
            <td className="pl-4 font-semibold">{money(average)}</td>
            <td className="pl-4">{money(lowest)}</td><td className="pl-4">{money(latest.price)}</td>
          </tr>)}</tbody>
      </table>
    </div>
    <h3 className="mb-2 mt-5 font-semibold">{t("buy.trend")} · {history.currency} / {unit}</h3>
    <ol className="max-h-80 space-y-3 overflow-y-auto pr-2">
      {history.prices.map((point, i) => <li key={i}>
        <div className="flex flex-wrap justify-between gap-x-3">
          <span className="break-words">{date(new Date(point.at))} · {point.supplier} · {point.reference} · {point.received.toLocaleString(locale)} {quantityUnit}</span>
          <strong className="tabular-nums">{money(point.price)}</strong>
        </div>
        <div className="mt-1 h-1.5 rounded bg-slate-100 dark:bg-slate-800">
          <div className="h-full rounded bg-orange-600" style={{ width: `${maximum ? point.price / maximum * 100 : 0}%` }} />
        </div>
      </li>)}
    </ol>
  </details>;
}

export function PurchasingPanel({ data, catalog, currency, canEdit, suggestions }: {
  data: Purchasing; catalog: AccessoryMaterial[]; currency: Currency; canEdit: boolean; suggestions: PurchaseLine[];
}) {
  const { t, lang } = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<{ supplierId: string; lines: (PurchaseLine | null)[] }[] | null>(null);
  const [manual, setManual] = useState<(PurchaseLine | null)[]>([]);
  const [manualSupplier, setManualSupplier] = useState(data.suppliers[0]?.id ?? "");
  const groups = drafts ?? [{ supplierId: manualSupplier, lines: manual }];
  const options = useMemo(() => canEdit && suggestions.length ? comparePurchases(data, currency, suggestions) : [],
    [canEdit, data, currency, suggestions]);
  const money = new Intl.NumberFormat(getIntlLocale(lang), { style: "currency", currency }).format;
  const costs = groups.map(({ supplierId, lines }) => {
    const vendor = data.suppliers.find((entry) => entry.id === supplierId);
    const items = lines.filter((item) => item !== null);
    return vendor && items.length ? purchaseTotals(items, vendor, currency) : null;
  });
  const count = groups.filter((group) => group.lines.some(Boolean)).length;
  const locale = getIntlLocale(lang);
  const date = (at: string) => new Date(at).toLocaleString(locale);
  const unit = (item: PurchaseLine) => item.accessoryId ? t("extra.unit") : "g";
  function submit(action: PurchaseAction) {
    setError("");
    start(async () => {
      try {
        const response = await fetch("/api/purchasing", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision: data.revision, action }),
        });
        if (!response.ok) {
          const body = await response.json();
          setError(t(typeof body.error === "string" && body.error.startsWith("buy.") ? body.error : "buy.error"));
          return;
        }
        refreshNotifications();
        router.refresh();
      } catch (cause) {
        console.error("Purchase request failed", cause);
        setError(t("buy.error"));
      }
    });
  }
  function supplierForm(supplier?: Purchasing["suppliers"][number]) {
    const rules = supplier?.terms?.[currency];
    return <form className={`${row} py-2`} onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      submit({ action: "supplier", id: supplier?.id, name: String(values.get("name")), contact: String(values.get("contact")),
        delivery: { leadDays: Number(values.get("leadDays")), bufferDays: Number(values.get("bufferDays")) },
        conditions: { currency, terms: { shipping: Number(values.get("shipping")), minimum: Number(values.get("minimum")),
          freeFrom: values.get("freeFrom") === "" ? null : Number(values.get("freeFrom")) } } });
    }}>
      <label className="grow">{t("buy.supplier")}<input className={field} name="name" required maxLength={200} defaultValue={supplier?.name} /></label>
      <label className="grow">{t("buy.contact")}<input className={field} name="contact" maxLength={500} defaultValue={supplier?.contact} /></label>
      {(["shipping", "freeFrom", "minimum"] as const).map((key) => <label key={key} className="min-w-0">
        {t(`buy.${key}`)} ({currency})
        <input className={field} name={key} type="number" min={0} max={1e9} step="any"
          placeholder={key === "freeFrom" ? t("buy.noThreshold") : "0"} defaultValue={rules?.[key] ?? ""} />
      </label>)}
      {(["leadDays", "bufferDays"] as const).map((key) => <label key={key} className="min-w-0">
        {t(`buy.${key}`)}
        <input className={field} name={key} type="number" min={0} max={365} required
          defaultValue={(supplier?.delivery ?? defaultDelivery)[key]} />
      </label>)}
      <button className={button}>{t(supplier ? "buy.save" : "buy.add")}</button>
      {supplier && <button className={button} type="button" onClick={() => {
        if (confirm(t("buy.removeConfirm", { name: supplier.name }))) submit({ action: "remove", id: supplier.id });
      }}>{t("buy.remove")}</button>}
    </form>;
  }
  return <fieldset disabled={pending} className="min-w-0 space-y-5">
    {error && <p role="alert" className="sticky top-2 z-10 rounded bg-red-100 p-3 text-red-900">{error}</p>}
    <details className={card} open={!data.suppliers.length && canEdit}>
      <summary className="cursor-pointer text-lg font-semibold">{t("buy.suppliers")} ({data.suppliers.length})</summary>
      {data.suppliers.map((supplier) => <div key={supplier.id} className="break-words border-b py-2 dark:border-slate-700">
        {canEdit ? supplierForm(supplier) : `${supplier.name} · ${supplier.contact}`}
      </div>)}
      {canEdit && supplierForm()}
    </details>
    {canEdit && data.suppliers.length > 0 && <details className={card}>
      <summary className="cursor-pointer text-lg font-semibold">{t("buy.new")}</summary>
      <form className="mt-3 space-y-4" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const orders = groups.flatMap(({ lines }, index) => {
          if (!lines.some(Boolean)) return [];
          const get = (key: string) => String(values.get(`${index}-${key}`));
          return [{ supplierId: get("supplier"), reference: get("reference"),
            lines: lines.flatMap((item, i) => item ? [{ ...item, name: item.accessoryId ? item.name : get(`name${i}`),
              quantity: Number(get(`quantity${i}`)), price: Number(get(`price${i}`)) }] : []) }];
        });
        if (drafts) submit({ action: "orders", currency, drafts: orders });
        else submit({ action: "order", currency, ...orders[0] });
      }}>
        <p>{t("buy.help")}</p>
        {!drafts && !manual.some(Boolean) && suggestions.length > 0 && <section className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
          <h3 className="font-semibold">{t("buy.options")}</h3>
          <p>{t("buy.optionsHelp")}</p>
          {!options.length && <p>{t("buy.incomplete")}</p>}
          {options.map((option, i) => <div key={i} className={`${row} justify-between border-t pt-2 dark:border-slate-700`}>
            <div>
              <strong>{option.name || (option.groups.length === 1
                ? data.suppliers.find((vendor) => vendor.id === option.groups[0].supplierId)?.name : t("buy.splitLabel"))} · {money(option.total)}</strong>
              <p>{t("buy.shipping")}: {money(option.shipping)}</p>
              {option.missing > 0 && <p className="text-amber-700 dark:text-amber-400">{t("buy.below", { amount: money(option.missing) })}</p>}
            </div>
            <button type="button" className={i === 0 ? primary : button} onClick={() => setDrafts(option.groups)}>{t("buy.select")}</button>
          </div>)}
        </section>}
        {drafts ? <div className="space-y-2">
          <p>{t("buy.splitHelp")}</p>
          <button type="button" className={button} onClick={() => {
            if (confirm(t("buy.discardConfirm"))) setDrafts(null);
          }}>{t("buy.discard")}</button>
        </div> : suggestions.length > 0 && <div className={row}>
          <button type="button" className={button} disabled={manual.some(Boolean)}
            onClick={() => setManual(suggestions)}>{t("buy.use")}</button>
          <button type="button" className={button} disabled={manual.some(Boolean)}
            onClick={() => setDrafts(splitPurchases(data, currency, suggestions))}>{t("buy.split")}</button>
        </div>}
        {groups.map(({ supplierId, lines }, index) => {
          if (drafts && !lines.some(Boolean)) return null;
          function setLines(updated: (PurchaseLine | null)[]) {
            if (!drafts) setManual(updated);
            else setDrafts(drafts.map((group, i) => i === index ? { ...group, lines: updated } : group));
          }
          return <fieldset key={drafts ? `split-${index}` : "manual"} className="min-w-0 space-y-3 border-t pt-3 dark:border-slate-700">
        {drafts && !supplierId && <legend className="font-medium text-amber-700 dark:text-amber-400">{t("buy.unassigned")}</legend>}
        <div className={row}>
          <label className="min-w-0 grow">{t("buy.supplier")}<select required name={`${index}-supplier`} value={supplierId} className={field}
            onChange={(event) => {
              const id = event.target.value;
              if (drafts) setDrafts(drafts.map((group, i) => i === index ? { ...group, supplierId: id } : group));
              else setManualSupplier(id);
            }}>
            <option value="" disabled>{t("buy.choose")}</option>
            {data.suppliers.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select></label>
          <label className="grow">{t("buy.reference")}<input name={`${index}-reference`} className={field} maxLength={100} /></label>
        </div>
        <div className={row}>
          <select aria-label={t("buy.part")} className={`${field} sm:w-64`} value="" onChange={(event) => {
            const item = catalog.find((entry) => entry.id === event.target.value);
            if (item) setLines([...lines, { accessoryId: item.id, name: item.name, units: item.unitsPerPack, quantity: 1, price: item.pricePerPack }]);
          }}>
            <option value="" disabled>{t("buy.part")}</option>
            {catalog.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <button type="button" className={button} onClick={() => setLines([...lines,
            { accessoryId: null, name: "", units: 1, quantity: 1000, price: 0 }])}>{t("buy.filament")}</button>
        </div>
        {lines.map((item, i) => item && <div key={i} className={row}>
          {item.accessoryId ? <strong className="grow break-words py-2">{item.name} · {item.units} {unit(item)}</strong> :
            <label className="grow">Filament<input className={field} required name={`${index}-name${i}`} maxLength={500} defaultValue={item.name} /></label>}
          <label className="w-32">{item.accessoryId ? t("buy.packs") : "g"}
            <input className={field} type="number" required min={1} max={Math.floor(1e9 / item.units)} name={`${index}-quantity${i}`} defaultValue={item.quantity}
              onChange={(event) => setLines(lines.map((line, j) => j === i ? { ...item, quantity: Number(event.target.value) } : line))} /></label>
          <label className="w-40">{currency} / {item.accessoryId ? t("buy.pack") : "kg"}
            <input className={field} type="number" required min={0} max={1e9} step="any" name={`${index}-price${i}`} defaultValue={item.price}
              onChange={(event) => setLines(lines.map((line, j) => j === i ? { ...item, price: Number(event.target.value) } : line))} /></label>
          <button type="button" className={button} onClick={() => setLines(lines.map((line, j) => i === j ? null : line))}>{t("buy.remove")}</button>
        </div>)}
          {costs[index] && <div className="tabular-nums">
            <p>{t("buy.goods")}: {money(costs[index].goods)} · {t("buy.shipping")}: {money(costs[index].shipping)} · <strong>{money(costs[index].total)}</strong></p>
            {costs[index].missing > 0 && <p role="status" className="text-amber-700 dark:text-amber-400">{t("buy.below", { amount: money(costs[index].missing) })}</p>}
          </div>}
          </fieldset>;
        })}
        {count > 1 && costs.filter(Boolean).length === count && <p className="font-semibold">{t("buy.total")}: {money(costs.reduce((sum, cost) => sum + (cost?.total ?? 0), 0))}</p>}
        <button className={primary} disabled={!count}>{drafts ? t("buy.recordAll", { count }) : t("buy.record")}</button>
      </form>
    </details>}
    <PurchasePrices orders={data.orders} />
    <section className={card}>
      <h2 className="text-lg font-semibold">{t("buy.history")} ({data.orders.length})</h2>
      {data.orders.map((order) => {
        const remaining = order.lines.map((_, i) => outstanding(order, i));
        const open = !order.cancelledAt && remaining.some(Boolean);
        const status = order.cancelledAt ? "buy.cancelled" : !open ? "buy.done" : order.receipts.length ? "buy.partial" : "buy.open";
        const money = new Intl.NumberFormat(locale, { style: "currency", currency: order.currency }).format;
        const { total, goods, shipping } = purchaseTotals(order.lines, order.supplier, order.currency);
        return <details key={order.id} className="mt-3 border-t pt-3 dark:border-slate-700">
          <summary className="cursor-pointer break-words"><strong>{order.supplier.name} · {order.reference || `#${order.id.slice(0, 8)}`}</strong>
            {" · "}{date(order.createdAt)} · {money(total)} · {t(status)}</summary>
          <p className="my-2 break-words">{order.supplier.contact}</p>
          <p className="mb-3">{t("buy.goods")}: {money(goods)} · {t("buy.shipping")}: {money(shipping)}</p>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const quantities = remaining.map((_, i) => Number(values.get(String(i))));
            if (!quantities.some(Boolean)) return setError(t("buy.invalid"));
            submit({ action: "receive", id: order.id, quantities });
          }}>
            {order.lines.map((item, i) => <div key={i} className={`${row} justify-between`}>
              <div className="break-words"><strong>{item.name}</strong> · {item.quantity} {item.accessoryId ? `${t("buy.packs")} × ${item.units} ${unit(item)}` : "g"}
                {" · "}{money(item.price)} / {item.accessoryId ? t("buy.pack") : "kg"}
                <p>{t("buy.received")}: {item.quantity * item.units - remaining[i]} / {item.quantity * item.units} {unit(item)}</p>
              </div>
              {open && canEdit && remaining[i] > 0 && <label>{t("buy.now")} ({unit(item)})
                <input className={`${field} w-36`} name={String(i)} type="number" min={0} max={remaining[i]} placeholder={`0 – ${remaining[i]}`} /></label>}
            </div>)}
            {open && canEdit && <div className={row}>
              <button className={primary}>{t("buy.receive")}</button>
              <button className={button} type="button" onClick={() => {
                if (confirm(t("buy.confirm"))) submit({ action: "receive", id: order.id, quantities: remaining });
              }}>{t("buy.all")}</button>
              <button className={button} type="button" onClick={() => {
                if (confirm(t("buy.cancelConfirm"))) submit({ action: "cancel", id: order.id });
              }}>{t("buy.cancel")}</button>
            </div>}
          </form>
          {order.receipts.map((receipt, i) => <p key={i} className="mt-2 break-words">{date(receipt.at)} · {receipt.quantities.flatMap((value, j) =>
            value ? [`${order.lines[j].name}: +${value} ${unit(order.lines[j])}`] : []).join(" · ")}</p>)}
          {order.cancelledAt && <p>{t("buy.cancelled")} · {date(order.cancelledAt)}</p>}
        </details>;
      })}
    </section>
  </fieldset>;
}
