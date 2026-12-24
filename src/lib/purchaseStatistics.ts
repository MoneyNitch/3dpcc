import { localDateKey } from "./orderFilters";
import { filamentPurchaseName, purchaseTotals, type PurchaseOrder } from "./purchasing";
import type { AccessoryStockMovement, Currency, MaterialBooking } from "./types";

interface SupplierSpend {
  name: string;
  at: string;
  total: number;
}

function period() {
  return {
    spending: new Map<Currency, { goods: number; shipping: number; suppliers: Map<string, SupplierSpend> }>(),
    materials: new Map<string, { name: string; filament: boolean; received: number; used: number }>(),
  };
}

export function purchaseStatistics(orders: PurchaseOrder[], movements: AccessoryStockMovement[], bookings: MaterialBooking[]) {
  const overall = period();
  const months = new Map<string, ReturnType<typeof period>>();
  function periods(at: string) {
    const month = localDateKey(new Date(at)).slice(0, 7);
    const entry = months.get(month) ?? period();
    months.set(month, entry);
    return [entry, overall];
  }
  function material(target: typeof overall, id: string | null, label: string, received: number, used: number) {
    const name = id ? label : filamentPurchaseName(label);
    const key = id ? `part:${id}` : `filament:${name.toLowerCase()}`;
    const row = target.materials.get(key) ?? { name, filament: !id, received: 0, used: 0 };
    row.received += received;
    row.used += used;
    target.materials.set(key, row);
  }

  for (const order of orders) {
    if (!order.receipts.length) continue;
    const { currency, supplier, lines } = order;
    const freight = purchaseTotals(lines, supplier, currency).shipping;
    const received = lines.map((line) => ({ ...line, quantity: 0 }));
    let previous = 0;
    for (const [index, receipt] of order.receipts.entries()) {
      const targets = periods(receipt.at);
      receipt.quantities.forEach((quantity, i) => {
        if (!quantity) return;
        const line = lines[i];
        received[i].quantity += quantity / line.units;
        for (const target of targets) material(target, line.accessoryId, line.name, quantity, 0);
      });
      // Round cumulative goods so split deliveries of a pack add up to its price.
      const cumulative = purchaseTotals(received, supplier, currency).goods;
      const goods = cumulative - previous;
      previous = cumulative;
      const shipping = index === 0 ? freight : 0;
      for (const target of targets) {
        const costs = target.spending.get(currency) ?? { goods: 0, shipping: 0, suppliers: new Map<string, SupplierSpend>() };
        costs.goods += goods;
        costs.shipping += shipping;
        const vendor = costs.suppliers.get(supplier.id);
        costs.suppliers.set(supplier.id, {
          name: vendor && vendor.at > order.createdAt ? vendor.name : supplier.name,
          at: vendor && vendor.at > order.createdAt ? vendor.at : order.createdAt,
          total: (vendor?.total ?? 0) + goods + shipping,
        });
        target.spending.set(currency, costs);
      }
    }
  }
  for (const movement of movements) {
    if (movement.kind !== "consumption") continue;
    for (const target of periods(movement.createdAt)) {
      material(target, movement.accessoryId, movement.accessoryName, 0, -movement.quantity);
    }
  }
  for (const booking of bookings) {
    if (booking.status !== "confirmed") continue;
    for (const target of periods(booking.createdAt)) {
      material(target, null, booking.spoolName, 0, booking.kind === "reversal" ? -booking.grams : booking.grams);
    }
  }
  return { overall, months: [...months.entries()].sort(([a], [b]) => b.localeCompare(a)) };
}
