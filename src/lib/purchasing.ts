import { z } from "zod";
import { CURRENCY_CODES } from "./currency";
import type { AccessoryMaterial, AccessoryStockMovement, Currency } from "./types";

const name = z.string().trim().min(1).max(200);
const quantity = z.number().int().positive().max(1_000_000_000);
const amount = z.number().nonnegative().max(1_000_000_000);
const terms = z.strictObject({ shipping: amount, minimum: amount, freeFrom: amount.nullable() });
export const defaultDelivery = { leadDays: 5, bufferDays: 2 };
const delivery = z.strictObject({
  leadDays: z.number().int().min(0).max(365),
  bufferDays: z.number().int().min(0).max(365),
});
const supplier = z.strictObject({ id: z.uuid(), name, contact: z.string().trim().max(500),
  delivery: delivery.optional(),
  terms: z.partialRecord(z.enum(CURRENCY_CODES), terms).optional() });
const line = z.strictObject({
  accessoryId: z.string().min(1).max(100).nullable(),
  name: z.string().trim().min(1).max(500),
  quantity, units: quantity, price: amount,
}).refine((item) => item.accessoryId ? item.quantity * item.units <= 1_000_000_000 : item.units === 1);
const quantities = z.array(quantity.or(z.literal(0))).min(1).max(100).refine((values) => values.some(Boolean));
const order = z.strictObject({
  id: z.uuid(), supplier, reference: z.string().trim().max(100), createdAt: z.iso.datetime(),
  currency: z.enum(CURRENCY_CODES), lines: z.array(line).min(1).max(100),
  receipts: z.array(z.strictObject({ at: z.iso.datetime(), quantities })),
  cancelledAt: z.iso.datetime().nullable(),
}).refine((value) => value.receipts.every((receipt) => receipt.quantities.length === value.lines.length) &&
  value.lines.every((item, i) => value.receipts.reduce((sum, receipt) => sum + receipt.quantities[i], 0) <= item.quantity * item.units));

export const purchasingSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  suppliers: z.array(supplier).refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
  orders: z.array(order).refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
});
const draft = z.strictObject({ supplierId: z.uuid(), reference: z.string().trim().max(100),
  lines: z.array(line).min(1).max(100) });
export const purchaseActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("supplier"), id: z.uuid().optional(), name, contact: supplier.shape.contact,
    delivery: delivery.optional(),
    conditions: z.strictObject({ currency: z.enum(CURRENCY_CODES), terms }).optional() }),
  z.strictObject({ action: z.literal("remove"), id: z.uuid() }),
  draft.extend({ action: z.literal("order"), currency: z.enum(CURRENCY_CODES) }),
  z.strictObject({ action: z.literal("orders"), currency: z.enum(CURRENCY_CODES), drafts: z.array(draft).min(1).max(100) }),
  z.strictObject({ action: z.literal("receive"), id: z.uuid(), quantities }),
  z.strictObject({ action: z.literal("cancel"), id: z.uuid() }),
]);
export type Purchasing = z.infer<typeof purchasingSchema>;
export type PurchaseAction = z.infer<typeof purchaseActionSchema>;
export type PurchaseOrder = Purchasing["orders"][number];
export type PurchaseLine = PurchaseOrder["lines"][number];

export function readPurchasing(data?: string): Purchasing {
  return data === undefined ? { revision: 0, suppliers: [], orders: [] } : purchasingSchema.parse(JSON.parse(data));
}

export function outstanding(order: PurchaseOrder, index: number) {
  const item = order.lines[index];
  return item.quantity * item.units - order.receipts.reduce((sum, receipt) => sum + receipt.quantities[index], 0);
}

interface PurchasePrice {
  at: string;
  reference: string;
  supplierId: string;
  supplier: string;
  received: number;
  price: number;
}

interface PriceHistory {
  key: string;
  name: string;
  currency: Currency;
  filament: boolean;
  prices: PurchasePrice[];
}

export function filamentPurchaseName(label: string) {
  // Shopping suggestions append the source spool, not part of the material name.
  return label.replace(/ · (Spoolman|FilaMan) #\d+$/, "").trim();
}

function priceIdentity(accessoryId: string | null, label: string, currency: Currency) {
  const filament = accessoryId === null;
  const name = filament ? filamentPurchaseName(label) : label;
  return { name, filament, key: JSON.stringify([currency, filament, accessoryId ?? name.toLowerCase()]) };
}

export function purchasePriceHistory(orders: PurchaseOrder[]) {
  const histories = new Map<string, PriceHistory>();
  for (const order of [...orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    order.lines.forEach((item, index) => {
      const received = item.quantity * item.units - outstanding(order, index);
      if (!received) return;
      const { name, filament, key } = priceIdentity(item.accessoryId, item.name, order.currency);
      let history = histories.get(key);
      if (!history) {
        history = { key, name, currency: order.currency, filament, prices: [] };
        histories.set(key, history);
      }
      history.prices.push({
        at: order.createdAt, reference: order.reference || `#${order.id.slice(0, 8)}`,
        supplierId: order.supplier.id, supplier: order.supplier.name, received, price: item.price / item.units,
      });
    });
  }
  return [...histories.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function compareSuppliers(prices: PurchasePrice[]) {
  const suppliers = new Map<string, { latest: PurchasePrice; lowest: number; quantity: number; total: number }>();
  for (const point of prices) {
    const entry = suppliers.get(point.supplierId) ?? { latest: point, lowest: point.price, quantity: 0, total: 0 };
    if (point.at > entry.latest.at) entry.latest = point;
    entry.lowest = Math.min(entry.lowest, point.price);
    entry.quantity += point.received;
    entry.total += point.price * point.received;
    suppliers.set(point.supplierId, entry);
  }
  return [...suppliers.values()].map((entry) => ({ ...entry, average: entry.total / entry.quantity }))
    .sort((a, b) => a.average - b.average);
}

export function incomingAccessories(orders: PurchaseOrder[]) {
  const incoming = new Map<string, number>();
  for (const order of orders) {
    if (order.cancelledAt) continue;
    order.lines.forEach(({ accessoryId }, i) => {
      if (accessoryId) incoming.set(accessoryId, (incoming.get(accessoryId) ?? 0) + outstanding(order, i));
    });
  }
  return incoming;
}

export function supplierRecommendations(data: Purchasing, currency: Currency) {
  const suppliers = new Map(data.suppliers.map((supplier) => [supplier.id, supplier.name]));
  const histories = new Map(purchasePriceHistory(data.orders.filter((order) => order.currency === currency))
    .map((history) => [history.key, history.prices]));
  return (accessoryId: string | null, name: string, quantity: number) => {
    const { key, filament } = priceIdentity(accessoryId, name, currency);
    const prices = histories.get(key);
    if (!prices) return null;
    const best = compareSuppliers(prices).find((entry) => suppliers.has(entry.latest.supplierId));
    if (!best) return null;
    const units = filament ? quantity / 1000 : quantity;
    return {
      supplierId: best.latest.supplierId,
      supplier: suppliers.get(best.latest.supplierId),
      average: best.average,
      savings: Math.max(0, (prices[0].price - best.average) * units),
    };
  };
}

export function purchaseTotals(lines: PurchaseLine[], vendor: PurchaseOrder["supplier"], currency: Currency) {
  const rules = vendor.terms?.[currency];
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
  const round = (value: number) => Number(value.toFixed(digits));
  const goods = round(lines.reduce((sum, item) => sum + item.quantity * item.price / (item.accessoryId ? 1 : 1000), 0));
  const shipping = rules && (rules.freeFrom === null || goods < rules.freeFrom) ? round(rules.shipping) : 0;
  const missing = round(Math.max(0, (rules?.minimum ?? 0) - goods));
  return { goods, shipping, missing, total: round(goods + shipping) };
}

function pricedLine(item: PurchaseLine, average: number) {
  return { ...item, price: Number((average * item.units).toFixed(6)) };
}

export function splitPurchases(data: Purchasing, currency: Currency, suggestions: PurchaseLine[]) {
  const recommend = supplierRecommendations(data, currency);
  const groups = new Map<string, PurchaseLine[]>();
  for (const item of suggestions) {
    const result = recommend(item.accessoryId, item.name, item.quantity * item.units);
    const supplierId = result?.supplierId ?? "";
    const lines = groups.get(supplierId) ?? [];
    lines.push(result ? pricedLine(item, result.average) : item);
    groups.set(supplierId, lines);
  }
  return [...groups].map(([supplierId, lines]) => ({ supplierId, lines }));
}

export function comparePurchases(data: Purchasing, currency: Currency, suggestions: PurchaseLine[]) {
  const split = splitPurchases(data, currency, suggestions);
  const prices = new Map(purchasePriceHistory(data.orders.filter((order) => order.currency === currency))
    .map((history) => [history.key, new Map(compareSuppliers(history.prices).map((entry) => [entry.latest.supplierId, entry.average]))]));
  function option(name: string, groups: typeof split) {
    let shipping = 0;
    let total = 0;
    let missing = 0;
    for (const group of groups) {
      const vendor = data.suppliers.find((item) => item.id === group.supplierId);
      if (!vendor) return null;
      const costs = purchaseTotals(group.lines, vendor, currency);
      shipping += costs.shipping;
      total += costs.total;
      missing += costs.missing;
    }
    return { name, groups, shipping, total, missing };
  }
  const options = [option("", split)];
  for (const vendor of data.suppliers) {
    const lines: PurchaseLine[] = [];
    for (const item of suggestions) {
      const price = prices.get(priceIdentity(item.accessoryId, item.name, currency).key)?.get(vendor.id);
      if (price === undefined) break;
      lines.push(pricedLine(item, price));
    }
    if (lines.length === suggestions.length && !(split.length === 1 && split[0].supplierId === vendor.id)) {
      options.push(option(vendor.name, [{ supplierId: vendor.id, lines }]));
    }
  }
  return options.filter((entry) => entry !== null).sort((a, b) => a.total - b.total);
}

export function preparePurchase(current: Purchasing, action: PurchaseAction, catalog: AccessoryMaterial[], currency: Currency) {
  const next = { ...current, revision: current.revision + 1 };
  const movements: AccessoryStockMovement[] = [];
  const now = new Date().toISOString();
  if (action.action === "supplier" || action.action === "remove") {
    if (action.id && !current.suppliers.some((item) => item.id === action.id)) return null;
    next.suppliers = current.suppliers.filter((item) => item.id !== action.id);
    if (action.action === "supplier") {
      const previous = current.suppliers.find((item) => item.id === action.id);
      const updated = action.conditions;
      if (updated && updated.currency !== currency) return null;
      next.suppliers.push({ id: action.id ?? crypto.randomUUID(), name: action.name, contact: action.contact,
        delivery: action.delivery ?? previous?.delivery ?? defaultDelivery,
        terms: updated ? { ...previous?.terms, [currency]: updated.terms } : previous?.terms });
    }
  } else if (action.action === "order" || action.action === "orders") {
    if (currency !== action.currency) return null;
    const orders: PurchaseOrder[] = [];
    for (const draft of action.action === "order" ? [action] : action.drafts) {
      const vendor = current.suppliers.find((item) => item.id === draft.supplierId);
      if (!vendor) return null;
      for (const item of draft.lines) {
        if (!item.accessoryId) continue;
        const part = catalog.find((entry) => entry.id === item.accessoryId);
        if (!part || part.unitsPerPack !== item.units || part.name !== item.name) return null;
      }
      orders.push({ id: crypto.randomUUID(), supplier: vendor, reference: draft.reference, createdAt: now,
        currency, lines: draft.lines, receipts: [], cancelledAt: null });
    }
    next.orders = [...orders, ...current.orders];
  } else {
    const existing = current.orders.find((item) => item.id === action.id);
    if (!existing || existing.cancelledAt || !existing.lines.some((_, i) => outstanding(existing, i))) return null;
    const updated = { ...existing };
    if (action.action === "cancel") updated.cancelledAt = now;
    else {
      if (action.quantities.length !== existing.lines.length) return null;
      for (const [i, received] of action.quantities.entries()) {
        if (received > outstanding(existing, i)) return null;
        const item = existing.lines[i];
        if (!received || !item.accessoryId) continue;
        movements.push({
          id: crypto.randomUUID(), accessoryId: item.accessoryId, accessoryName: item.name,
          quantity: received, kind: "receipt", createdAt: now,
          reference: `#${existing.id.slice(0, 8)} · ${existing.supplier.name.slice(0, 180)}`,
          referenceKey: `purchase:${existing.id}:${existing.receipts.length}:${i}`,
        });
      }
      updated.receipts = [...existing.receipts, { at: now, quantities: action.quantities }];
    }
    next.orders = current.orders.map((entry) => entry.id === updated.id ? updated : entry);
  }
  return { next, movements };
}
