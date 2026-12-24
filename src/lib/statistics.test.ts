import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateAllPlatesCost, defaultCostInputs } from "./costCalculator";
import { defaultSettings } from "./db/shared";
import { calculatePrintStatistics, calculateProductionStatistics, previousProductionPeriod, printerEconomics, productionChange, productionRecords } from "./statistics";
import { calculateOrderSnapshot, createOrderCalculation } from "./orderCalculation";
import type { ParsedPlate, ParsedPrint, PrintOrder } from "./types";

const plate: ParsedPlate = {
  totalWeightGrams: 100,
  printTimeSeconds: 1800,
  totalPrintTimeSeconds: 3600,
  layerCount: 10,
  nozzleDiameterMm: null,
  printerModelId: null,
  bedType: null,
  filaments: [{
    filamentId: "1",
    type: "PLA",
    color: "#CCCCCC",
    usedGramsTotal: 100,
    usedMetersTotal: 0,
    usedForObject: true,
    usedForSupport: false,
  }],
  objects: [],
  categoryTotals: [],
  categoryByFilament: [],
  thumbnailBase64: null,
};

const print: ParsedPrint = {
  id: "print-1",
  fileName: "sample.3mf",
  createdAt: "2026-01-01T00:00:00.000Z",
  plate,
};

function order(status: PrintOrder["status"], quantity = 1): PrintOrder {
  return {
    id: `order-${status}`,
    customerName: "Test",
    status,
    dueDate: null,
    notes: "",
    items: [{ printId: print.id, quantity }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("printer payback uses assigned orders, all plates, quantities and capped failure depreciation", () => {
  const printer = { ...defaultSettings.printers[0], purchasePrice: 100, lifetimeHours: 50 };
  const settings = { ...defaultSettings, printers: [printer, { ...printer, id: "idle" }] };
  const completed = { ...order("completed", 2), printerId: printer.id };
  const calculation = createOrderCalculation(completed, [{ print, costInputs: null }], settings);
  calculation.inputs = { laborMinutes: 0, packagingCost: 0, shippingCost: 0, marginPercent: 0, discountPercent: 10, vatPercent: 19 };
  calculation.items = [{ ...calculation.items[0], materialCost: 25, extraCost: 0, energyCost: 0, machineCost: 0 }];
  const actuals = { materialTotal: 20, extraCostsTotal: 0, energyCost: 0, machineCost: 10,
    laborCost: 0, packagingCost: 0, shippingCost: 0,
    failures: [{ reason: "Jam", minutes: 60, cost: 1, grams: 5 }] };
  const saved = { ...completed, calculation, actuals };
  const report = printerEconomics([
    saved, { ...saved, id: "second", actuals: { ...actuals, machineCost: 4, failures: [] } },
    { ...saved, printerId: null }, { ...saved, printerId: "removed" },
    { ...saved, calculation: { ...calculation, currency: "USD" } },
    { ...saved, status: "open" }, { ...saved, items: order("completed").items },
    { ...saved, actuals: undefined },
  ], [{ ...print, plates: [plate, plate] }], settings);
  assert.equal(report.unassigned, 2);
  assert.equal(report.foreignCurrency, 1);
  const [active, idle] = report.printers;
  assert.equal(active.count, 2);
  assert.equal(active.revenue, 90);
  assert.equal(active.profit, 35);
  assert.equal(active.depreciation, 13);
  assert.equal(active.recovered, 48);
  assert.equal(active.remaining, 52);
  assert.equal(active.ordersLeft, 3);
  assert.equal(idle.ordersLeft, null);
  const fractional = printerEconomics([{ ...saved, actuals: {
    ...actuals, materialTotal: 44.9, machineCost: 0, failures: [],
  } }], [print], settings).printers[0];
  assert.equal(fractional.ordersLeft, 999);

  const missing = printerEconomics([saved], [], settings).printers[0];
  assert.equal(missing.missingTime, 1);
  assert.equal(missing.depreciation, 1);
  const loss = printerEconomics([{ ...saved, actuals: { ...actuals, laborCost: 100 } }], [print], settings).printers[0];
  assert.equal(loss.ordersLeft, null);
  assert.ok(loss.remaining > printer.purchasePrice);
  const paid = printerEconomics([saved], [print], { ...settings, printers: [{ ...printer, purchasePrice: 5, lifetimeHours: 1 }] }).printers[0];
  assert.equal(paid.depreciation, 5);
  assert.equal(paid.ordersLeft, 0);
  assert.equal(paid.remaining, 0);
  assert.equal(printerEconomics([saved], [print], { ...settings, printers: [{ ...printer, purchasePrice: 0 }] }).printers[0].ordersLeft, null);
});

test("previous period has the same inclusive length across leap days and year boundaries", () => {
  const records = ["2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01"].map((date) => ({ date, data: null }));
  const prior = previousProductionPeriod(records, "2024-03-01", "2024-03-02");
  assert.equal(prior?.first, "2024-02-28");
  assert.equal(prior?.last, "2024-02-29");
  assert.equal(prior?.completed, 2);
  assert.equal(prior?.included, 0);
  assert.equal(previousProductionPeriod([], "2026-01-01", "2026-01-01")?.first, "2025-12-31");
  assert.equal(previousProductionPeriod([], "", "2026-01-01"), null);
  assert.equal(previousProductionPeriod([], "2026-01-02", "2026-01-01"), null);
});

test("changes distinguish losses, cost savings and zero baselines", () => {
  assert.deepEqual(productionChange("actualProfit", -5, -10), { difference: 5, ratio: 0.5, favorable: true });
  assert.deepEqual(productionChange("actualCost", 75, 100), { difference: -25, ratio: -0.25, favorable: true });
  assert.deepEqual(productionChange("failureCount", 2, 0), { difference: 2, ratio: null, favorable: false });
  assert.equal(productionChange("revenue", 80, 100).favorable, false);
  assert.equal(productionChange("failureCost", 0, 0).difference, 0);
});

test("production includes only completed orders with actuals and matching positions", () => {
  const completed = order("completed");
  const calculation = createOrderCalculation(completed, [{ print, costInputs: null }], defaultSettings);
  calculation.currency = "EUR";
  calculation.inputs = { laborMinutes: 0, packagingCost: 0, shippingCost: 0,
    marginPercent: 20, discountPercent: 10, vatPercent: 19 };
  calculation.items = [{ ...calculation.items[0], materialCost: 100, machineCost: 0, energyCost: 0, extraCost: 0 }];
  const actuals = { materialTotal: 100, extraCostsTotal: 0, energyCost: 0, machineCost: 0,
    laborCost: 5, packagingCost: 0, shippingCost: 0,
    failures: [{ reason: "Jam", cost: 4, minutes: 15, grams: 8.5 }] };
  const saved = { ...completed, calculation, actuals };
  const records = productionRecords([
    saved, { ...saved, id: "second", actuals: { ...actuals,
      failures: [{ reason: " jam ", cost: 6, minutes: 25, grams: 12 }] } },
    { ...saved, id: "foreign", calculation: { ...calculation, currency: "USD" }, actuals: { ...actuals, failures: [] } },
    { ...saved, id: "stale", items: order("completed", 2).items },
    { ...saved, id: "unplanned", calculation: undefined },
    { ...saved, id: "no-actuals", actuals: undefined },
    { ...saved, id: "open", status: "open" }, { ...saved, id: "cancelled", status: "cancelled" },
  ]);
  const result = calculateProductionStatistics(records);
  assert.equal(result.completed, 6);
  assert.equal(result.included, 3);
  const [eur, usd] = result.groups;
  const { trend, ...totals } = eur;
  assert.equal(trend.size, 1);
  assert.deepEqual([...trend.values()][0], {
    revenue: 216, actualCost: 220, actualProfit: -4, failureCount: 2, failureCost: 10,
  });
  assert.deepEqual(totals, {
    revenue: 216,
    currency: "EUR", orders: 2, plannedCost: 200, actualCost: 220, plannedProfit: 16, actualProfit: -4,
    failureCost: 10, failureCount: 2, failureMinutes: 40, failureGrams: 20.5,
    reasons: new Map([["jam", { label: "Jam", count: 2, cost: 10 }]]),
  });
  assert.equal(usd.currency, "USD");
  assert.equal(usd.actualProfit, 3);
  assert.equal(usd.failureCount, 0);

  const dated = productionRecords([{
    ...saved, history: [
      { type: "completed", at: new Date(2026, 0, 2, 12).toISOString() },
      { type: "completed", at: new Date(2026, 1, 28, 12).toISOString() },
      { type: "updated", at: new Date(2026, 2, 4, 12).toISOString() },
    ],
  }, { ...saved, id: "legacy", updatedAt: new Date(2026, 2, 1, 12).toISOString() }]);
  const daily = calculateProductionStatistics(dated, "2026-02-28", "2026-03-01");
  assert.deepEqual([...daily.groups[0].trend.keys()], ["2026-02-28", "2026-03-01"]);
  assert.equal(calculateProductionStatistics(dated, "2026-03-01", "2026-03-01").included, 1);
  assert.equal(calculateProductionStatistics(dated, "", "2026-02-27").completed, 0);
  assert.deepEqual([...calculateProductionStatistics(dated).groups[0].trend.keys()], ["2026-02", "2026-03"]);
});

test("aggregates saved print time and material and values only completed orders", () => {
  const result = calculatePrintStatistics(
    [{ print, costInputs: defaultCostInputs(defaultSettings) }],
    [order("completed", 2), order("open", 5)],
    defaultSettings
  );

  assert.equal(result.printCount, 1);
  assert.equal(result.printTimeSeconds, 3600);
  assert.equal(result.materialGrams, 100);
  assert.equal(result.materials[0]?.type, "PLA");
  assert.equal(result.materials[0]?.grams, 100);
  assert.equal(
    result.completedOrderValue,
    calculateAllPlatesCost([plate], defaultSettings, {
      ...defaultCostInputs(defaultSettings),
      quantity: 2,
    }).totalPrice
  );
});

test("completed orders use their frozen order price instead of current print settings", () => {
  const completed = order("completed");
  const snapshot = createOrderCalculation(completed, [{ print, costInputs: null }], defaultSettings);
  snapshot.inputs.shippingCost = 25;
  const changedSettings = structuredClone(defaultSettings);
  changedSettings.materials[0].pricePerKg = 900;
  const result = calculatePrintStatistics(
    [{ print, costInputs: null }], [{ ...completed, calculation: snapshot }], changedSettings,
  );
  assert.equal(result.completedOrderValue, calculateOrderSnapshot(snapshot).totals.totalPrice);
  const mixed = calculatePrintStatistics(
    [{ print, costInputs: null }],
    [{ ...completed, calculation: snapshot }, { ...completed, id: "foreign-order", calculation: { ...snapshot, currency: "USD" } }],
    { ...defaultSettings, general: { ...defaultSettings.general, currency: "EUR" } },
  );
  assert.equal(mixed.completedOrderValue, result.completedOrderValue);
  assert.deepEqual(mixed.completedOrderValues, [
    { currency: "EUR", value: result.completedOrderValue },
    { currency: "USD", value: result.completedOrderValue },
  ]);
});
