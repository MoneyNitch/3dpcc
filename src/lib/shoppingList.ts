import { addAccessoryUsage, consumptionKey } from "./accessoryUsage";
import { ApiError } from "./api/http";
import { externalSpoolKey, spoolConsumptionForFilaments, type ExternalSpool } from "./externalFilaments";
import { inventoryUsage } from "./inventoryStatistics";
import { filamentPurchaseName, incomingAccessories, outstanding, type PurchaseOrder } from "./purchasing";
import type { AccessoryMaterial, AccessoryStockMovement, MaterialBooking, ParsedPlate, PrintCostInputs, PrintOrder } from "./types";

export type ShoppingPrint = { plates: ParsedPlate[]; inputs: PrintCostInputs };
type Demand = {
  name: string;
  reserved: number;
  orders: Map<string, { customer: string; quantity: number; dueDate: string | null }>;
};
type FilamentDemand = Demand & { remaining: number | null; pricePerKg: number | null; ordered: number };

function filamentKey(name: string) {
  return `filament:${filamentPurchaseName(name).toLowerCase()}`;
}

export function needsReservation(order: PrintOrder) {
  return order.status === "open" || order.status === "in_progress";
}

function reserve(row: Demand, order: PrintOrder, quantity: number) {
  if (quantity <= 0) return;
  row.reserved += quantity;
  row.orders.set(order.id, {
    customer: order.customerName, dueDate: order.dueDate ?? null, quantity: (row.orders.get(order.id)?.quantity ?? 0) + quantity,
  });
}

export function shoppingList(
  orders: PrintOrder[], prints: Map<string, ShoppingPrint>, catalog: AccessoryMaterial[],
  movements: AccessoryStockMovement[], liveSpools: ExternalSpool[],
  { days = 30, bookings = [], purchases = [], now = new Date() }: {
    days?: 30 | 60 | 90; bookings?: MaterialBooking[]; purchases?: PurchaseOrder[]; now?: Date;
  } = {},
) {
  const incoming = incomingAccessories(purchases);
  const live = new Map(liveSpools.map((spool) => [externalSpoolKey(spool), spool]));
  const bookingName = (booking: MaterialBooking) => live.get(externalSpoolKey({
    provider: booking.provider, sourceUrl: booking.sourceUrl, id: booking.spoolId,
  }))?.name ?? booking.spoolName;
  const [{ usage: consumed }] = inventoryUsage(movements, bookings, now, [90], (booking) => filamentKey(bookingName(booking)));
  const forecast = (key: string) => Math.max(0, (consumed.get(key) ?? 0) * days / 90);
  const booked = new Map(movements.filter((entry) => entry.kind === "consumption")
    .map((entry) => [entry.referenceKey, -entry.quantity]));
  const accessories = new Map<string, Demand>(catalog.map((item) => [item.id,
    { name: item.name, reserved: 0, orders: new Map() }]));
  const filament = new Map<string, FilamentDemand>();
  function material(name: string, key = filamentKey(name)) {
    let row = filament.get(key);
    if (!row) {
      row = { name: filamentPurchaseName(name), reserved: 0, orders: new Map(), remaining: null, pricePerKg: null, ordered: 0 };
      filament.set(key, row);
    }
    return row;
  }
  const incomplete = new Set<string>();
  for (const spool of live.values()) {
    const row = material(spool.name);
    if (spool.remainingGrams === null) incomplete.add(filamentKey(spool.name));
    else row.remaining = (row.remaining ?? 0) + spool.remainingGrams;
    row.pricePerKg ??= spool.pricePerKg;
  }
  for (const booking of bookings) {
    const name = bookingName(booking);
    if (forecast(filamentKey(name)) > 0) material(name);
  }
  for (const purchase of purchases) {
    if (purchase.cancelledAt) continue;
    purchase.lines.forEach((line, index) => {
      if (!line.accessoryId) material(line.name).ordered += outstanding(purchase, index);
    });
  }
  const issues = new Map<string, string>();
  for (const order of orders.filter(needsReservation)) {
    const usage = new Map<string, number>();
    for (const item of order.items) {
      const source = prints.get(item.printId);
      if (!source) {
        issues.set(order.id, order.customerName);
        continue;
      }
      const { inputs, plates } = source;
      const multiplier = item.quantity * inputs.quantity;
      const extras = inputs.extraCosts ?? [];
      for (const extra of extras) {
        if (extra.accessoryId && !accessories.has(extra.accessoryId)) {
          accessories.set(extra.accessoryId, { name: extra.name, reserved: 0, orders: new Map() });
        }
      }
      try {
        addAccessoryUsage(usage, extras, multiplier);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.set(order.id, order.customerName);
      }
      const filaments = plates.flatMap((plate) => plate.filaments);
      const selected = inputs.externalSpools ?? {};
      for (const [key, { spool, grams }] of spoolConsumptionForFilaments(filaments, selected, multiplier)) {
        if (grams <= 0) continue;
        const current = spool.sourceUrl ? live.get(key) : undefined;
        if (!current) incomplete.add(filamentKey(spool.name));
        reserve(material(current?.name ?? spool.name), order, grams);
      }
      for (const f of filaments) {
        if (selected[f.filamentId] || f.usedGramsTotal <= 0) continue;
        const name = `${f.type} ${f.color}`;
        const key = `unassigned:${name.toLowerCase()}`;
        reserve(material(name, key), order, f.usedGramsTotal * multiplier);
      }
    }
    for (const [id, quantity] of usage) {
      const row = accessories.get(id);
      const deducted = booked.get(consumptionKey("order", order.id, id)) ?? 0;
      if (row) reserve(row, order, quantity - deducted);
    }
  }

  const items = new Map(catalog.map((item) => [item.id, item]));
  const parts = [...accessories].map(([id, row]) => {
    const item = items.get(id);
    const available = item ? item.stockQuantity - row.reserved : null;
    const ordered = incoming.get(id) ?? 0;
    const projected = Math.ceil(forecast(`part:${id}`));
    const demand = Math.max(row.reserved, projected);
    const short = item ? Math.max(0, demand + (item.minimumStock ?? 0) - item.stockQuantity - ordered) : null;
    const packs = item && short !== null ? Math.ceil(short / item.unitsPerPack) : null;
    return { ...row, id, item, available, short, packs, ordered, projected, demand, used90: consumed.get(`part:${id}`) ?? 0 };
  }).filter((row) => row.demand > 0 || row.packs || row.ordered);
  const spools = [...filament].map(([key, row]) => {
    const remaining = incomplete.has(key) ? null : row.remaining;
    const available = remaining === null ? null : Number((remaining - row.reserved).toFixed(6));
    const projected = Number(forecast(key).toFixed(6));
    const demand = Math.max(row.reserved, projected);
    const short = remaining === null ? null : Math.max(0, Math.ceil(Number((demand - remaining - row.ordered).toFixed(6))));
    return { ...row, remaining, available, projected, demand, short, used90: consumed.get(key) ?? 0 };
  }).filter((row) => row.demand > 0 || row.ordered > 0);
  return { parts, spools, issues };
}
