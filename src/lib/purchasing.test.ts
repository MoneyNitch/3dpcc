import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseStatistics } from "./purchaseStatistics";
import { supplierPerformance } from "./supplierPerformance";
import { inventoryStatistics } from "./inventoryStatistics";
import type { AccessoryStockMovement, MaterialBooking } from "./types";
import { comparePurchases, compareSuppliers, purchasePriceHistory, purchaseTotals, splitPurchases, supplierRecommendations, type PurchaseOrder } from "./purchasing";

function order(day: number, supplier: string, price: number, units: number, receipts: number[]): PurchaseOrder {
  const at = `2026-01-0${day}T12:00:00.000Z`;
  return {
    id: String(day), reference: "", createdAt: at, cancelledAt: null, currency: "EUR",
    supplier: { id: supplier, name: supplier, contact: "" },
    lines: [{ name: "Clip", accessoryId: "clip", units, price, quantity: 2 }],
    receipts: receipts.map((amount) => ({ at, quantities: [amount] })),
  };
}

test("supplier punctuality uses final receipt, original weekday promise and no safety buffer", () => {
  const friday = "2026-01-02T12:00:00Z";
  const monday = "2026-01-05T12:00:00Z";
  const tuesday = "2026-01-06T12:00:00Z";
  const base = order(2, "A", 10, 10, []);
  base.supplier.delivery = { leadDays: 1, bufferDays: 5 };
  const orders = [
    { ...base, receipts: [{ at: monday, quantities: [20] }] },
    { ...base, id: "split", receipts: [{ at: friday, quantities: [10] }, { at: tuesday, quantities: [10] }] },
    { ...base, id: "partial", receipts: [{ at: monday, quantities: [5] }] },
    { ...base, id: "cancel", cancelledAt: tuesday, receipts: [{ at: monday, quantities: [5] }] },
  ];
  const current = { ...base.supplier, name: "Renamed", delivery: { leadDays: 7, bufferDays: 0 } };
  const [row] = supplierPerformance({ revision: 1, orders, suppliers: [current] }, "2026-01-07");
  assert.equal(row.name, "Renamed");
  assert.deepEqual([row.completed, row.onTime, row.punctuality, row.split], [2, 1, 0.5, 1]);
  assert.deepEqual([row.averageDays, row.averageDelay], [3.5, 1]);
  assert.deepEqual([row.open, row.partial, row.overdue], [1, 1, 1]);
  assert.equal(row.prices[0].average, 1);
});

test("legacy suppliers use five workdays and do not get a zero rating before completion", () => {
  const open = order(2, "A", 2, 5, [5]);
  const data = { revision: 0, suppliers: [], orders: [open, { ...open, id: "second", currency: "USD" as const }] };
  const [row] = supplierPerformance(data, "2026-01-09");
  assert.deepEqual([row.overdue, row.punctuality, row.averageDays, row.averageDelay], [0, null, null, null]);
  assert.deepEqual(row.prices.map((item) => item.currency).sort(), ["EUR", "USD"]);
  assert.equal(supplierPerformance(data, "2026-01-10")[0].overdue, 2);
});

test("supplier ranking weights delivered units, counts split receipts once and keeps cancelled partials", () => {
  const partial = order(3, "A", 10, 5, [2, 3]);
  partial.cancelledAt = partial.createdAt;
  partial.supplier.name = "Renamed";
  const histories = purchasePriceHistory([
    order(1, "A", 10, 10, [15]), partial, order(4, "B", 1, 10, []), order(2, "B", 14, 10, [10]),
  ]);
  assert.equal(histories.length, 1);
  assert.deepEqual(histories[0].prices.map((point) => point.price), [2, 1.4, 1]);
  const suppliers = compareSuppliers(histories[0].prices);
  assert.deepEqual(suppliers.map((entry) => entry.latest.supplier), ["Renamed", "B"]);
  assert.deepEqual([suppliers[0].average, suppliers[0].quantity, suppliers[0].lowest], [1.25, 20, 1]);
});

test("filament prices stay per kg across spools without mixing currencies, variants or accessories", () => {
  const filament = (day: number, name: string, price: number): PurchaseOrder => ({
    ...order(day, "A", price, 1, [500]),
    lines: [{ name, accessoryId: null, units: 1, quantity: 1000, price }],
  });
  const histories = purchasePriceHistory([
    filament(1, "Clip · FilaMan #12", 15), filament(2, "CLIP · Spoolman #4", 25),
    { ...filament(3, "Clip", 9), currency: "USD" }, order(4, "A", 1, 10, [1]), filament(5, "Clip blue", 10),
  ]);
  assert.equal(histories.length, 4);
  const material = histories.find((entry) => entry.prices.length === 2);
  assert.ok(material);
  assert.equal(material.name, "CLIP");
  assert.equal(compareSuppliers(material.prices)[0].average, 20);
});

test("recommendations use active suppliers and compare the weighted price with the last delivered order", () => {
  const orders = [
    order(1, "A", 10, 10, [15]), order(2, "A", 10, 5, [5]),
    order(3, "Removed", 1, 10, [10]), order(4, "B", 15, 10, [10]), order(5, "B", 1, 10, []),
  ];
  const suppliers = [{ ...orders[0].supplier, name: "Current A" }, orders[3].supplier];
  const recommend = supplierRecommendations({ revision: 1, suppliers, orders }, "EUR");
  assert.deepEqual(recommend("clip", "Renamed part", 40), { supplierId: "A", supplier: "Current A", average: 1.25, savings: 10 });
  assert.equal(recommend("other", "Clip", 40), null);
  assert.equal(supplierRecommendations({ revision: 1, suppliers: [], orders }, "EUR")("clip", "Clip", 40), null);
});

test("filament savings scale the same-currency kg price difference to the requested grams", () => {
  const orders = [order(1, "A", 16, 1, [1]), order(2, "B", 20, 1, [1]), order(3, "B", 1, 1, [1])];
  for (const entry of orders) entry.lines[0] = { name: "PLA · Spoolman #1", accessoryId: null, quantity: 1000, units: 1, price: entry.lines[0].price };
  orders[2].currency = "USD";
  const suppliers = [orders[0].supplier, orders[1].supplier];
  const recommend = supplierRecommendations({ revision: 1, suppliers, orders }, "EUR");
  assert.deepEqual(recommend(null, "pla · FilaMan #9", 750), { supplierId: "A", supplier: "A", average: 16, savings: 3 });
});

test("split groups by supplier ID, adapts pack prices and leaves unmatched items unassigned", () => {
  const a = order(1, "A", 5, 10, [10]);
  const b = order(2, "B", 15, 10, [10]);
  b.lines[0] = { name: "PLA", accessoryId: null, units: 1, quantity: 1000, price: 18 };
  const suppliers = [a.supplier, { ...b.supplier, name: "A" }];
  const clips = { ...a.lines[0], units: 30, price: 20 };
  const spool = { ...b.lines[0], quantity: 750, price: 25 };
  const unknown = { ...clips, accessoryId: "new" };
  const results = splitPurchases({ revision: 1, suppliers, orders: [a, b] }, "EUR", [clips, spool, unknown, clips]);
  assert.deepEqual(results, [
    { supplierId: "A", lines: [{ ...clips, price: 15 }, { ...clips, price: 15 }] },
    { supplierId: "B", lines: [{ ...spool, price: 18 }] },
    { supplierId: "", lines: [unknown] },
  ]);
  assert.equal(clips.price, 20);
});

test("shipping thresholds and minimums use goods only, in the order currency", () => {
  const vendor = { ...order(1, "A", 1, 1, []).supplier,
    terms: { EUR: { shipping: 6, freeFrom: 20, minimum: 21 } } };
  const filament = { name: "PLA", accessoryId: null, quantity: 500, units: 1, price: 40 };
  assert.deepEqual(purchaseTotals([filament], vendor, "EUR"), { goods: 20, shipping: 0, missing: 1, total: 20 });
  assert.deepEqual(purchaseTotals([{ ...filament, quantity: 475 }], vendor, "EUR"),
    { goods: 19, shipping: 6, missing: 2, total: 25 });
  assert.deepEqual(purchaseTotals([filament], vendor, "USD"), { goods: 20, shipping: 0, missing: 0, total: 20 });
});

test("a complete single supplier can beat a split after shipping; partial catalogs are not ranked alone", () => {
  const a = order(1, "A", 10, 10, [10]);
  const b = order(2, "B", 8, 10, [10]);
  const second = { ...b.lines[0], accessoryId: "nut", name: "Nut", quantity: 1 };
  b.lines = [second];
  a.lines.push({ ...second, price: 9 });
  a.receipts[0].quantities.push(10);
  const suppliers = [a.supplier, b.supplier].map((vendor) => ({ ...vendor,
    terms: { EUR: { shipping: 5, freeFrom: null, minimum: 12 } } }));
  const data = { revision: 1, suppliers, orders: [a, b] };
  const options = comparePurchases(data, "EUR", [a.lines[0], second]);
  assert.deepEqual(options.map(({ total, shipping, missing, groups }) =>
    [total, shipping, missing, groups.map((group) => group.supplierId)]), [[34, 5, 0, ["A"]], [38, 10, 4, ["A", "B"]]]);
  assert.equal(options[0].groups[0].lines[1].price, 9);
  assert.deepEqual(comparePurchases(data, "EUR", [second, { ...second, accessoryId: "unknown" }]), []);
});

test("monthly spend counts partial packs at receipt, original freight once and currencies separately", () => {
  const jan = "2026-01-15T12:00:00Z";
  const feb = "2026-02-15T12:00:00Z";
  const partial = order(1, "A", 1, 3, []);
  partial.supplier.terms = { EUR: { shipping: 5, freeFrom: 10, minimum: 0 } };
  partial.receipts = [{ at: jan, quantities: [1] }, { at: feb, quantities: [1] }, { at: feb, quantities: [1] }];
  partial.cancelledAt = feb;
  const other = order(2, "A", 8, 10, [10]);
  other.currency = "USD";
  const { months, overall } = purchaseStatistics([partial, other, order(3, "B", 100, 1, [])], [], []);
  assert.deepEqual(months.map(([key]) => key), ["2026-02", "2026-01"]);
  assert.equal(months[1][1].spending.get("EUR")?.goods, 0.33);
  assert.equal(months[1][1].spending.get("EUR")?.shipping, 5);
  assert.equal(months[0][1].spending.get("EUR")?.goods.toFixed(2), "0.67");
  assert.equal(months[0][1].spending.get("EUR")?.shipping, 0);
  assert.equal(overall.spending.get("EUR")?.suppliers.get("A")?.total.toFixed(2), "6.00");
  assert.equal(overall.spending.get("USD")?.goods, 8);
  assert.equal(overall.materials.get("part:clip")?.received, 13);
});

test("usage follows confirmed postings, not purchases, adjustments or unconfirmed bookings", () => {
  const createdAt = "2026-01-15T12:00:00Z";
  const movement: AccessoryStockMovement = { id: "1", accessoryId: "clip", accessoryName: "Clip",
    quantity: -3, kind: "consumption", createdAt, reference: "", referenceKey: null };
  const booking: MaterialBooking = { id: "1", printId: "p", provider: "spoolman", sourceUrl: "", spoolId: 1,
    spoolName: "PLA", grams: 70, kind: "consumption", status: "confirmed", createdAt };
  const spool = order(1, "A", 20, 1, [500]);
  spool.lines[0] = { name: "pla · Spoolman #1", accessoryId: null, units: 1, quantity: 1000, price: 20 };
  const { months, overall } = purchaseStatistics([spool], [movement, { ...movement, kind: "adjustment" }],
    [booking, { ...booking, status: "uncertain" }, { ...booking, kind: "reversal", createdAt: "2026-02-10T12:00:00Z" }]);
  assert.equal(overall.spending.get("EUR")?.goods, 10);
  assert.equal(overall.materials.get("part:clip")?.used, 3);
  assert.equal(overall.materials.get("filament:pla")?.received, 500);
  assert.equal(overall.materials.get("filament:pla")?.used, 0);
  assert.equal(months[0][1].materials.get("filament:pla")?.used, -70);
  assert.equal(months[0][1].spending.size, 0);
});

test("coverage includes the first calendar day of each period and values loose units at pack prices", () => {
  const now = new Date(2026, 11, 24, 14);
  const part = { id: "a", name: "Clip", pricePerPack: 8, unitsPerPack: 20, stockQuantity: 15 };
  const movements = [0, 29, 30, 89, 90, 364, 365, -1].map((days): AccessoryStockMovement => ({
    id: String(days), accessoryId: "a", accessoryName: "Clip", quantity: -5, kind: "consumption",
    reference: "", referenceKey: null, createdAt: new Date(2026, 11, 24 - days).toISOString(),
  }));
  const report = inventoryStatistics([part], [], [...movements, { ...movements[0], kind: "adjustment" }], [], now);
  assert.equal(report.accessories, 6);
  assert.deepEqual(report.rows[0].forecasts.map(({ used, remaining }) => [used, remaining]),
    [[10, 45], [20, 67.5], [30, 182.5]]);
});

test("spool valuation distinguishes missing stock and prices and matches only confirmed usage from the same source", () => {
  const now = new Date("2026-12-24T14:00:00Z");
  const spool = { provider: "spoolman" as const, sourceUrl: "https://example.test", id: 1, name: "Blue",
    material: "PLA", color: null, remainingGrams: 250, pricePerKg: 20 };
  const booking: MaterialBooking = { id: "b", printId: "p", provider: spool.provider, sourceUrl: spool.sourceUrl,
    spoolId: 1, spoolName: "Old name", grams: 150, kind: "consumption", status: "confirmed", createdAt: now.toISOString() };
  const report = inventoryStatistics([], [spool, { ...spool, id: 2, remainingGrams: null },
    { ...spool, id: 3, pricePerKg: null }, { ...spool, id: 4, pricePerKg: 0 }], [], [
    booking, { ...booking, kind: "reversal", grams: 25 }, { ...booking, sourceUrl: "https://old.test" },
    { ...booking, provider: "filaman" }, { ...booking, status: "uncertain" }, { ...booking, spoolId: 2 },
    { ...booking, spoolId: 3 },
  ], now);
  assert.equal(report.filament, 5);
  assert.equal(report.unknown, 2);
  assert.deepEqual(report.rows.map((item) => [item.value, item.forecasts[1].remaining]),
    [[5, 180], [null, null], [null, 150], [0, null]]);
  assert.ok(!JSON.stringify(report).includes(spool.sourceUrl));
});
