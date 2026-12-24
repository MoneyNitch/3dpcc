import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultCostInputs } from "./costCalculator";
import { defaultSettings } from "./db/shared";
import { bookPrintInventory, printInventoryTargets } from "./printInventory";
import { shoppingList } from "./shoppingList";
import { orderDurationFromMap, printDurations } from "./orderPlanning";
import type { PurchaseOrder } from "./purchasing";
import type { MaterialBooking, ParsedPlate, PrintOrder } from "./types";

const printId = "11111111-1111-4111-8111-111111111111";
const spool = {
  provider: "spoolman" as const, id: 7, sourceUrl: "http://localhost:7912",
  name: "PLA spool", pricePerKg: 20, remainingGrams: 500, material: "PLA", color: "#CCCCCC",
};
function plate(grams: number, filamentId: string): ParsedPlate {
  return {
    totalWeightGrams: grams, printTimeSeconds: 60, totalPrintTimeSeconds: 60,
    layerCount: 1, nozzleDiameterMm: null, printerModelId: null, bedType: null,
    filaments: [{
      filamentId, type: "PLA", color: "#CCCCCC", usedGramsTotal: grams,
      usedMetersTotal: 0, usedForObject: true, usedForSupport: false,
    }],
    objects: [], categoryTotals: [], categoryByFilament: [], thumbnailBase64: null,
  };
}
const booking: MaterialBooking = {
  id: "booking", printId, provider: spool.provider, sourceUrl: spool.sourceUrl,
  spoolId: spool.id, spoolName: spool.name, grams: 10, kind: "consumption",
  status: "confirmed", createdAt: new Date().toISOString(),
};

test("calendar multiplies all plate durations by saved print and order quantities", () => {
  const first = plate(10, "1");
  const durations = printDurations([{ id: printId, fileName: "Fixture", createdAt: "", plate: first,
    plates: [first, { ...first, totalPrintTimeSeconds: 120 }] }], new Map([[printId, 3]]));
  assert.equal(orderDurationFromMap({ id: "o", customerName: "Test", status: "open", dueDate: null,
    notes: "", createdAt: "", updatedAt: "", items: [{ printId, quantity: 2 }] }, durations), 1080);
});

test("shopping aggregates active orders, credits order bookings and buys whole packs including minimum stock", () => {
  const inputs = defaultCostInputs(defaultSettings);
  inputs.quantity = 2;
  inputs.externalSpools = { "1": spool, "2": spool };
  inputs.extraCosts = [{ id: "extra", name: "Clips", quantity: 2, cost: 0.4, accessoryId: "clips" }];
  const prints = new Map([[printId, { inputs, plates: [plate(10, "1"), plate(20, "2"), plate(5, "3")] }]]);
  const order: PrintOrder = { id: "first", status: "open", customerName: "Test", dueDate: null, notes: "",
    items: [{ printId, quantity: 3 }], createdAt: "", updatedAt: "" };
  const item = { id: "clips", name: "Clips", stockQuantity: 5, minimumStock: 4, unitsPerPack: 10, pricePerPack: 4 };
  const result = shoppingList([order, { ...order, id: "second", status: "in_progress" },
    { ...order, status: "completed" }, { ...order, status: "ready" }, { ...order, status: "cancelled" }],
    prints, [item, { ...item, id: "bolts", stockQuantity: 0 }],
    [{ id: "movement", kind: "consumption", accessoryId: "clips", accessoryName: "Clips", quantity: -12,
      reference: "Order", referenceKey: "consumption:order:first:clips", createdAt: "" }],
    [{ ...spool, remainingGrams: 300 }]);
  assert.equal(result.parts[0].reserved, 12);
  assert.deepEqual([...result.parts[0].orders.keys()], ["second"]);
  assert.equal(result.parts[0].short, 11);
  assert.equal(result.parts[0].packs, 2);
  assert.equal(result.parts[1].packs, 1);
  assert.equal(result.spools[0].reserved, 360);
  assert.equal(result.spools[0].short, 60);
  assert.equal(result.spools[1].reserved, 60);
  assert.equal(result.spools[1].short, null);
  assert.equal(item.stockQuantity, 5);
  assert.equal(spool.remainingGrams, 500);
  const disconnected = shoppingList([order], prints, [], [], [{ ...spool, sourceUrl: "http://other" }]);
  assert.equal(disconnected.spools[0].short, null);
  assert.equal(disconnected.parts[0].packs, null);
});

test("shopping forecasts net demand without adding reservations twice and rounds after crediting open packs", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const item = { id: "clips", name: "Clips", stockQuantity: 5, minimumStock: 4, unitsPerPack: 10, pricePerPack: 4 };
  const inputs = defaultCostInputs(defaultSettings);
  inputs.quantity = 1;
  inputs.extraCosts = [{ id: "extra", name: "Clips", quantity: 45, cost: 1, accessoryId: item.id }];
  const order: PrintOrder = { id: "first", status: "open", customerName: "Test", dueDate: null, notes: "",
    items: [{ printId, quantity: 1 }], createdAt: "", updatedAt: "" };
  const movement = { id: "m", accessoryId: item.id, accessoryName: item.name, quantity: -90, kind: "consumption" as const,
    reference: "", referenceKey: null, createdAt: now.toISOString() };
  const purchase: PurchaseOrder = { id: "po", supplier: { id: "s", name: "S", contact: "" }, currency: "EUR",
    reference: "", createdAt: now.toISOString(), cancelledAt: null, receipts: [{ at: now.toISOString(), quantities: [5] }],
    lines: [{ accessoryId: item.id, name: item.name, units: 10, quantity: 2, price: 4 }] };
  const plan = (days?: 30 | 60 | 90) => shoppingList([order], new Map([[printId, { inputs, plates: [] }]]), [item],
    [movement, { ...movement, createdAt: "2026-07-01T12:00:00Z" }], [], { days, now, purchases: [purchase] }).parts[0];
  assert.deepEqual([plan().projected, plan().demand, plan().short, plan().packs], [30, 45, 29, 3]);
  assert.deepEqual([plan(60).short, plan(60).packs, plan(90).packs], [44, 5, 8]);
});

test("forecast-only filament pools live spools and subtracts pending grams once, not cancelled deliveries", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const at = now.toISOString();
  const purchase: PurchaseOrder = { id: "po", supplier: { id: "s", name: "S", contact: "" }, currency: "EUR",
    reference: "", createdAt: at, cancelledAt: null, receipts: [{ at, quantities: [100] }],
    lines: [{ accessoryId: null, name: "PLA Spool · FilaMan #123", units: 1, quantity: 300, price: 20 }] };
  const bookings = [{ ...booking, createdAt: at, grams: 3000 }, { ...booking, createdAt: at, grams: 300, kind: "reversal" as const },
    { ...booking, createdAt: at, status: "uncertain" as const }];
  const plan = (remainingGrams: number | null) => shoppingList([], new Map(), [], [], [spool,
    { ...spool, provider: "filaman", name: "pla spool", remainingGrams }],
    { now, bookings, purchases: [purchase, { ...purchase, cancelledAt: at }] }).spools;
  const result = plan(150.5);
  assert.equal(result.length, 1);
  const [row] = result;
  assert.deepEqual([row.projected, row.remaining, row.ordered, row.short], [900, 650.5, 200, 50]);
  assert.equal(plan(null)[0].short, null);
  assert.equal(plan(200)[0].short, 0);
});

test("groups shared spools across selected plates and scales print quantity exactly once", () => {
  const inputs = defaultCostInputs(defaultSettings);
  inputs.externalSpools = { "1": spool, "2": spool };
  inputs.quantity = 3;
  inputs.extraCosts = [{ id: "extra", name: "Clips", quantity: 2, cost: 0.4, accessoryId: "clips" }];
  const targets = printInventoryTargets(printId, [plate(10, "1"), plate(20, "2")], inputs, []);
  assert.equal(targets.length, 2);
  assert.equal(targets[0].body.grams, 90);
  assert.deepEqual(targets[1].body, { action: "consume", source: "print", sourceId: printId });
  const single = printInventoryTargets(printId, [plate(10, "1")], inputs, []);
  assert.equal(single[0].body.grams, 30);
});

test("ignores unselected spools, zero usage, and manual accessory entries", () => {
  const inputs = defaultCostInputs(defaultSettings);
  inputs.externalSpools = { "1": spool };
  inputs.extraCosts = [{ id: "manual", name: "Manual", quantity: 2, cost: 1 }];
  assert.deepEqual(printInventoryTargets(printId, [plate(0, "1"), plate(20, "2")], inputs, []), []);
});

test("never repeats confirmed, uncertain or pending spool bookings", async () => {
  const inputs = defaultCostInputs(defaultSettings);
  inputs.externalSpools = { "1": spool };
  for (const status of ["confirmed", "pending", "uncertain"] as const) {
    const targets = printInventoryTargets(printId, [plate(10, "1")], inputs, [{ ...booking, status }]);
    const outcome = await bookPrintInventory(targets, async () => {
      assert.fail("An existing active booking must not trigger a request.");
    });
    assert.equal(outcome.results[0].status, status === "confirmed" ? "skipped" : "error");
  }
  const rejected = printInventoryTargets(printId, [plate(10, "1")], inputs, [{ ...booking, status: "rejected" }]);
  assert.equal(rejected[0].existing, undefined);
});

test("reports partial results, keeps processing independent entries and never retries", async () => {
  const inputs = defaultCostInputs(defaultSettings);
  inputs.externalSpools = { "1": spool, "2": { ...spool, id: 8, name: "Second spool" } };
  inputs.extraCosts = [{ id: "extra", name: "Clips", quantity: 2, cost: 0.4, accessoryId: "clips" }];
  const targets = printInventoryTargets(printId, [plate(10, "1"), plate(20, "2")], inputs, []);
  const calls: string[] = [];
  const accessories = [{ id: "clips", name: "Clips", pricePerPack: 4, unitsPerPack: 10, stockQuantity: 8 }];
  const outcome = await bookPrintInventory(targets, async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return Response.json({ booking });
    if (calls.length === 2) return Response.json({ error: "uncertain" }, { status: 502 });
    return Response.json({ accessories });
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(outcome.results.map((result) => result.status), ["booked", "error", "booked"]);
  assert.equal(outcome.results[1].code, "uncertain");
  assert.deepEqual(outcome.accessories, accessories);
});

test("accessory duplicates are skipped but racing spool duplicates remain explicitly unclear", async () => {
  const outcome = await bookPrintInventory([
    { name: "Spool", url: "/api/filament-spools", body: {} },
    { name: "accessories", url: "/api/accessory-stock", body: {} },
  ], async () => Response.json({ error: "duplicate", code: "duplicate" }, { status: 409 }));
  assert.deepEqual(outcome.results.map((result) => result.status), ["error", "skipped"]);
  assert.equal(outcome.results[0].code, "uncertain");
});

test("known stock rejection is reported without stopping independent accessory booking", async () => {
  const outcome = await bookPrintInventory([
    { name: "Spool", url: "/api/filament-spools", body: {} },
    { name: "accessories", url: "/api/accessory-stock", body: {} },
  ], async (url) => String(url) === "/api/filament-spools"
    ? Response.json({ error: "stock" }, { status: 409 })
    : Response.json({ accessories: [] }));
  assert.equal(outcome.results[0].status, "error");
  assert.equal(outcome.results[0].code, "stock");
  assert.equal(outcome.results[1].status, "booked");
});

test("missing success payload is not reported as a completed booking", async () => {
  const outcome = await bookPrintInventory([
    { name: "Spool", url: "/api/filament-spools", body: {} },
    { name: "accessories", url: "/api/accessory-stock", body: {} },
  ], async () => Response.json({}));
  assert.deepEqual(outcome.results.map((result) => result.status), ["error", "error"]);
  assert.ok(outcome.results.every((result) => result.code === "uncertain"));
});
