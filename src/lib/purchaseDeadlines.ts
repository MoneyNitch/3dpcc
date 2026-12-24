import { defaultDelivery, supplierRecommendations, type Purchasing } from "./purchasing";
import type { shoppingList } from "./shoppingList";
import type { Currency } from "./types";

type Plan = ReturnType<typeof shoppingList>;
type Material = Plan["parts"][number] | Plan["spools"][number];

export function shiftWorkdays(date: Date, days: number) {
  if (!Number.isSafeInteger(days)) throw new RangeError("Expected an integer number of workdays");
  const result = new Date(date);
  const step = Math.sign(days);
  while (days !== 0) {
    result.setUTCDate(result.getUTCDate() + step);
    if (result.getUTCDay() !== 0 && result.getUTCDay() !== 6) days -= step;
  }
  return result.toISOString().slice(0, 10);
}

export function orderByDate(needed: string, { leadDays, bufferDays } = defaultDelivery) {
  const date = new Date(`${needed}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - bufferDays);
  // The latest possible delivery day must itself be a weekday.
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  return shiftWorkdays(date, -leadDays);
}

function needDate(row: Material, today: string) {
  const stock = "item" in row ? row.item?.stockQuantity : row.remaining;
  if (stock == null) return null;
  const supply = stock + row.ordered - ("item" in row ? row.item?.minimumStock ?? 0 : 0);
  if (supply < 0) return today;
  let needed: string | null = null;
  if (row.used90 > 0) {
    const days = Math.floor(supply * 90 / row.used90);
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    if (Number.isFinite(date.getTime()) && date.getUTCFullYear() <= 9999) needed = date.toISOString().slice(0, 10);
  }
  const reservations = [...row.orders.values()].map(({ dueDate, quantity }) => ({ date: dueDate || today, quantity }))
    .sort((a, b) => a.date.localeCompare(b.date));
  let reserved = 0;
  for (const entry of reservations) {
    reserved += entry.quantity;
    if (Number((reserved - supply).toFixed(6)) > 0) {
      if (!needed || entry.date < needed) needed = entry.date;
      break;
    }
  }
  return needed;
}

export function purchaseDeadlines(plan: Plan, purchasing: Purchasing, currency: Currency, today: string) {
  const recommend = supplierRecommendations(purchasing, currency);
  const suppliers = new Map(purchasing.suppliers.map((supplier) => [supplier.id, supplier]));
  const deadlines = [...plan.parts, ...plan.spools].flatMap((row) => {
    const needed = needDate(row, today);
    if (!needed) return [];
    const accessoryId = "item" in row ? row.id : null;
    const recommendation = recommend(accessoryId, row.name, row.short ?? 0);
    const supplier = recommendation && suppliers.get(recommendation.supplierId);
    const delivery = supplier?.delivery ?? defaultDelivery;
    const date = orderByDate(needed, delivery);
    return [{ accessoryId, name: row.name, supplier: supplier?.name, needed, date, ...delivery,
      id: accessoryId ? `part-${accessoryId}` : `filament-${row.name.toLowerCase()}` }];
  });
  return deadlines.sort((a, b) => a.date.localeCompare(b.date));
}

export type PurchaseDeadline = ReturnType<typeof purchaseDeadlines>[number];
