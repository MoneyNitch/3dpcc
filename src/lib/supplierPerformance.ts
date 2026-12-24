import { localDateKey } from "./orderFilters";
import { shiftWorkdays } from "./purchaseDeadlines";
import { compareSuppliers, defaultDelivery, outstanding, purchasePriceHistory, type Purchasing } from "./purchasing";
import type { Currency } from "./types";

interface Performance {
  id: string;
  name: string;
  completed: number;
  onTime: number;
  split: number;
  open: number;
  overdue: number;
  partial: number;
  deliveryDays: number;
  delayDays: number;
  prices: { name: string; currency: Currency; filament: boolean; average: number; latest: number }[];
}

function elapsed(start: string, end: string) {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000;
}

export function supplierPerformance(data: Purchasing, today: string) {
  const names = new Map(data.suppliers.map(({ id, name }) => [id, name]));
  const rows = new Map<string, Performance>();
  for (const order of [...data.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (order.cancelledAt && !order.receipts.length) continue;
    const { id, delivery } = order.supplier;
    const row: Performance = rows.get(id) ?? {
      id, name: names.get(id) ?? order.supplier.name, completed: 0, onTime: 0, split: 0,
      open: 0, overdue: 0, partial: 0, deliveryDays: 0, delayDays: 0, prices: [],
    };
    rows.set(id, row);
    if (order.cancelledAt) continue;
    const ordered = localDateKey(new Date(order.createdAt));
    const due = shiftWorkdays(new Date(ordered), (delivery ?? defaultDelivery).leadDays);
    if (order.lines.some((_, i) => outstanding(order, i) > 0)) {
      row.open++;
      if (order.receipts.length) row.partial++;
      if (due < today) row.overdue++;
      continue;
    }
    const completed = localDateKey(new Date(order.receipts.reduce((last, receipt) =>
      Math.max(last, Date.parse(receipt.at)), Date.parse(order.createdAt))));
    row.completed++;
    row.deliveryDays += elapsed(ordered, completed);
    if (completed <= due) row.onTime++;
    else row.delayDays += elapsed(due, completed);
    if (order.receipts.length > 1) row.split++;
  }
  for (const history of purchasePriceHistory(data.orders)) {
    for (const entry of compareSuppliers(history.prices)) {
      rows.get(entry.latest.supplierId)?.prices.push({
        name: history.name, currency: history.currency, filament: history.filament,
        average: entry.average, latest: entry.latest.price,
      });
    }
  }
  return [...rows.values()].map((row) => ({
    ...row,
    averageDays: row.completed ? row.deliveryDays / row.completed : null,
    punctuality: row.completed ? row.onTime / row.completed : null,
    averageDelay: row.completed > row.onTime ? row.delayDays / (row.completed - row.onTime) : null,
  })).sort((a, b) => a.name.localeCompare(b.name));
}
