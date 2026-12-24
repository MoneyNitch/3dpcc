import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSettings } from "./db/shared";
import { activeNotices } from "./notifications";
import { calendarJobs } from "./orderPlanning";
import { inventoryStatistics } from "./inventoryStatistics";
import { orderByDate, purchaseDeadlines } from "./purchaseDeadlines";
import { shoppingList } from "./shoppingList";
import { defaultCostInputs } from "./costCalculator";
import type { PurchaseOrder } from "./purchasing";
import { applyMaintenance, emptyMaintenance } from "./maintenance";
import type { PrintOrder } from "./types";

test("delivery buffer uses calendar days, then lead time skips weekends across a year boundary", () => {
  assert.equal(orderByDate("2027-01-05"), "2026-12-25");
  assert.equal(orderByDate("2027-01-04", { leadDays: 1, bufferDays: 0 }), "2027-01-01");
  assert.equal(orderByDate("2027-01-03", { leadDays: 0, bufferDays: 0 }), "2027-01-01");
});

test("the first uncovered reservation advances the deadline and current supplier terms override old snapshots", () => {
  const today = "2026-12-14";
  const now = new Date(`${today}T12:00:00Z`);
  const item = { id: "clip", name: "Clip", stockQuantity: 12, minimumStock: 2, unitsPerPack: 10, pricePerPack: 1 };
  const inputs = defaultCostInputs(defaultSettings);
  inputs.quantity = 1;
  inputs.extraCosts = [{ id: "extra", name: "Clip", quantity: 6, cost: 1, accessoryId: item.id }];
  const order: PrintOrder = { id: "later", customerName: "Test", dueDate: "2026-12-17", status: "open", notes: "",
    items: [{ printId: "p", quantity: 1 }], createdAt: "", updatedAt: "" };
  const vendor = { id: "s", name: "Supplier", contact: "" };
  const purchase: PurchaseOrder = { id: "po", supplier: vendor, currency: "EUR", createdAt: now.toISOString(),
    reference: "", lines: [{ name: "Clip", accessoryId: item.id, price: 1, quantity: 1, units: 10 }],
    receipts: [{ at: now.toISOString(), quantities: [10] }], cancelledAt: null };
  const data = { suppliers: [{ ...vendor, delivery: { leadDays: 2, bufferDays: 1 } }], orders: [purchase], revision: 1 };
  const movements = [{ id: "m", accessoryId: item.id, accessoryName: item.name, quantity: -90,
    kind: "consumption" as const, reference: "", referenceKey: null, createdAt: now.toISOString() }];
  const settings = { ...defaultSettings, accessoryMaterials: [item] };
  const plan = shoppingList([order, { ...order, id: "first", dueDate: "2026-12-15" }],
    new Map([["p", { inputs, plates: [] }]]), [item], movements, [], { now });
  const deadlines = purchaseDeadlines(plan, data, "EUR", today);
  assert.equal(deadlines[0].needed, "2026-12-17");
  assert.equal(deadlines[0].date, today);
  assert.equal(deadlines[0].supplier, vendor.name);
  const inventory = inventoryStatistics([item], [], movements, [], now);
  const alerts = (date: string, minimumStock = 2) => activeNotices({ ...settings, accessoryMaterials: [{ ...item, minimumStock }] },
    [], [], { settings: true, orders: true }, date, date, inventory, deadlines).map((notice) => notice.kind);
  assert.deepEqual(alerts("2026-12-13"), ["reorder"]);
  assert.deepEqual(alerts(today), ["deadline"]);
  assert.deepEqual(alerts(today, 12), ["stock"]);
  const fallback = purchaseDeadlines(plan, data, "USD", today)[0];
  assert.equal(fallback.supplier, undefined);
  assert.equal(fallback.date, "2026-12-08");
  const covered = shoppingList([order], new Map([["p", { inputs, plates: [] }]]), [item], movements, [],
    { now, purchases: [{ ...purchase, receipts: [] }] });
  assert.equal(purchaseDeadlines(covered, data, "EUR", today)[0].needed, "2027-01-03");
});

test("reorder alerts use exact 14-day coverage over 90 days, yielding to minimum stock", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const item = { id: "clip", name: "Clip", pricePerPack: 1, unitsPerPack: 10, stockQuantity: 14 };
  const movement = { id: "m", accessoryId: item.id, accessoryName: item.name, kind: "consumption" as const,
    quantity: -90, createdAt: "2026-10-20T12:00:00Z", reference: "", referenceKey: null };
  function notices(stockQuantity: number, minimumStock = 0, settings = true) {
    const accessoryMaterials = [{ ...item, stockQuantity, minimumStock }];
    const report = inventoryStatistics(accessoryMaterials, [], [movement], [], now);
    return activeNotices({ ...defaultSettings, accessoryMaterials }, [], [], { settings, orders: false },
      "2026-12-15", "2026-12-15", report);
  }
  assert.deepEqual(notices(14), [{ kind: "reorder", id: "clip", name: "Clip", days: 14, filament: false }]);
  assert.deepEqual(notices(14, 14).map((notice) => notice.kind), ["stock"]);
  assert.deepEqual(notices(15), []);
  assert.deepEqual(notices(10, 0, false), []);
});

test("only live spools with positive net usage and at most 14 days trigger alerts", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const spool = { provider: "spoolman" as const, sourceUrl: "https://example.test", id: 1, name: "PLA",
    material: "PLA", color: null, pricePerKg: null };
  const booking = { provider: spool.provider, sourceUrl: spool.sourceUrl, spoolId: spool.id, id: "booking",
    printId: "p", spoolName: spool.name, status: "confirmed" as const, kind: "consumption" as const,
    grams: 900, createdAt: now.toISOString() };
  function notices(remainingGrams: number | null, reversed = false) {
    const report = inventoryStatistics([], [{ ...spool, remainingGrams }], [],
      reversed ? [booking, { ...booking, kind: "reversal" }] : [booking], now);
    return activeNotices({ ...defaultSettings, accessoryMaterials: [] }, [], [], { settings: true, orders: false },
      "2026-12-15", "2026-12-15", report);
  }
  assert.deepEqual(notices(140), [{ kind: "reorder", id: "spoolman-1", name: "PLA · Spoolman #1", days: 14, filament: true }]);
  assert.deepEqual(notices(140.1), []);
  assert.deepEqual(notices(null), []);
  assert.deepEqual(notices(100, true), []);
});

test("calendar alerts respect local midnight, permissions, indefinite blocks and overdue precedence", () => {
  const printerId = defaultSettings.printers[0].id;
  const today = "2026-12-02";
  const start = `${today}T22:00:00Z`;
  const order: PrintOrder = { id: "running", printerId, customerName: "A", status: "in_progress", dueDate: today,
    notes: "", items: [], createdAt: start, updatedAt: start };
  const orders: PrintOrder[] = [order, { ...order, id: "old", dueDate: "2026-12-01" },
    { ...order, id: "later", dueDate: null }, { ...order, id: "done", status: "completed" },
    { ...order, id: "free", printerId: null }];
  const jobs = calendarJobs(orders, new Map()).map((job) => ({ ...job, durationSeconds: 1800 }));
  function alerts(blocked: boolean, timeZone: string, access = true) {
    const state = { ...emptyMaintenance(printerId), downtimes: blocked ? [{ id: "p", start, end: null, reason: "Repair" }] : [] };
    return activeNotices({ ...defaultSettings, maintenance: [state] }, orders, [], { orders: access, settings: false },
      today, today, undefined, [], { now: Date.parse(start), jobs, dayKey: new Intl.DateTimeFormat("sv-SE", { timeZone }).format })
      .map(({ kind, id }) => [kind, id]);
  }
  assert.deepEqual(alerts(false, "Europe/Berlin"), [["order", "old"]]);
  jobs.find((job) => job.id === "running")!.durationSeconds++;
  assert.deepEqual(alerts(false, "Europe/Berlin"), [["order", "old"], ["schedule", "running"]]);
  assert.deepEqual(alerts(false, "UTC"), [["order", "old"]]);
  assert.deepEqual(alerts(true, "UTC"), [["order", "old"], ["schedule", "running"], ["schedule", "later"]]);
  assert.deepEqual(alerts(true, "UTC", false), []);
});

test("active notifications follow permissions, due dates, completion and the orders switch", () => {
  const printerId = defaultSettings.printers[0].id;
  const state = applyMaintenance(emptyMaintenance(printerId), {
    action: "task", name: "Clean", days: 1, hours: null,
  }, 0, "2026-12-01");
  assert.ok(state);
  const settings = { ...defaultSettings, maintenance: [state] };
  const order: PrintOrder = {
    id: "order", customerName: "Customer", status: "open", dueDate: "2026-12-01",
    notes: "", items: [], createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
  };
  const today = "2026-12-02";
  const orders: PrintOrder[] = [order, { ...order, status: "completed" }, { ...order, status: "cancelled" }, { ...order, dueDate: today }];
  const all = { orders: true, settings: true };
  const kinds = (access: typeof all) => activeNotices(settings, orders, [], access, today, today).map((notice) => notice.kind);
  assert.deepEqual(kinds(all), ["order", "maintenance"]);
  assert.deepEqual(kinds({ orders: false, settings: true }), ["maintenance"]);
  assert.deepEqual(kinds({ orders: true, settings: false }), ["order"]);
  const done = applyMaintenance(state, { action: "complete", id: state.tasks[0].id, note: "" }, 0, today);
  assert.ok(done);
  settings.maintenance = [done];
  assert.deepEqual(kinds(all), ["order"]);
  settings.features = { ...settings.features, orders: false };
  assert.deepEqual(kinds(all), []);
});
