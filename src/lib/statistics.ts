import { calculateAllPlatesCost, defaultCostInputs } from "./costCalculator";
import type { AppSettings, ParsedPrint, PrintCostInputs, PrintOrder } from "./types";
import { calculateOrderSnapshot, compareOrderCosts, orderCalculationMatchesItems } from "./orderCalculation";
import type { Currency } from "./currency";
import { localDateKey } from "./orderFilters";
import { orderDurationFromMap, printDurations } from "./orderPlanning";

type ProductionPoint = {
  revenue: number;
  actualCost: number;
  actualProfit: number;
  failureCount: number;
  failureCost: number;
};

interface ProductionTotals extends ProductionPoint {
  currency: Currency;
  orders: number;
  plannedCost: number;
  plannedProfit: number;
  trend: Map<string, ProductionPoint>;
  failureMinutes: number;
  failureGrams: number;
  reasons: Map<string, { label: string; count: number; cost: number }>;
}

function completedOrderCosts(order: PrintOrder) {
  const { actuals, calculation } = order;
  if (order.status !== "completed" || !actuals || !calculation || !orderCalculationMatchesItems(order, calculation)) return null;
  const { totals } = calculateOrderSnapshot(calculation);
  const comparison = compareOrderCosts(totals, actuals);
  return {
    currency: calculation.currency, plannedCost: totals.subtotal, plannedProfit: comparison.plannedProfit,
    revenue: totals.priceBeforeVat - totals.quantityDiscountAmount, actualCost: comparison.actualCost,
    actualProfit: comparison.actualProfit, failureCost: comparison.failureCost, failures: actuals.failures,
  };
}

export function productionRecords(orders: PrintOrder[]) {
  return orders.filter((order) => order.status === "completed").map((order) => {
    const completedAt = order.history?.findLast((event) => event.type === "completed")?.at;
    const date = localDateKey(new Date(completedAt ?? order.updatedAt));
    return { date, data: completedOrderCosts(order) };
  });
}

export function printerEconomics(orders: PrintOrder[], prints: ParsedPrint[], settings: AppSettings) {
  const durations = printDurations(prints);
  const byPrinter = new Map(settings.printers.map((printer) => [printer.id, {
    printer, count: 0, revenue: 0, profit: 0, depreciation: 0, missingTime: 0,
  }]));
  let unassigned = 0;
  let foreignCurrency = 0;
  for (const order of orders) {
    const costs = completedOrderCosts(order);
    if (!costs || !order.actuals) continue;
    const row = order.printerId ? byPrinter.get(order.printerId) : undefined;
    if (!row) {
      unassigned++;
      continue;
    }
    if (costs.currency !== settings.general.currency) {
      foreignCurrency++;
      continue;
    }
    row.count++;
    row.revenue += costs.revenue;
    row.profit += costs.actualProfit;
    const { purchasePrice, lifetimeHours } = row.printer;
    const rate = lifetimeHours > 0 ? purchasePrice / lifetimeHours : 0;
    const seconds = orderDurationFromMap(order, durations);
    if (seconds === null) row.missingTime++;
    else row.depreciation += Math.min(order.actuals.machineCost, rate * seconds / 3600);
    for (const failure of costs.failures) {
      row.depreciation += Math.min(failure.cost, rate * failure.minutes / 60);
    }
  }
  const printers = [...byPrinter.values()].map((row) => {
    const price = row.printer.purchasePrice;
    const depreciation = Math.min(price, row.depreciation);
    const recovered = row.profit + depreciation;
    // Ignore floating-point noise at the payback and whole-order boundaries.
    const tolerance = Number.EPSILON * price * Math.max(1, row.count);
    const remaining = price - recovered > tolerance ? price - recovered : 0;
    const average = row.count && recovered > tolerance ? recovered / row.count : 0;
    const ordersLeft = price <= 0 ? null : remaining === 0 ? 0
      : average > 0 ? Math.ceil((remaining - tolerance) / average) : null;
    return { ...row, depreciation, recovered, remaining, ordersLeft };
  });
  return { printers, unassigned, foreignCurrency };
}

export type ProductionRecord = ReturnType<typeof productionRecords>[number];

export function previousProductionPeriod(records: ProductionRecord[], from: string, to: string) {
  if (!from || !to || from > to) return null;
  const start = Date.parse(from);
  const day = 86_400_000;
  const previousEnd = start - day;
  const previousStart = previousEnd - (Date.parse(to) - start);
  if (!Number.isFinite(previousStart) || previousStart < Date.parse("0001-01-01")) return null;
  const first = new Date(previousStart).toISOString().slice(0, 10);
  const last = new Date(previousEnd).toISOString().slice(0, 10);
  return { first, last, ...calculateProductionStatistics(records, first, last) };
}

export function productionChange(key: keyof ProductionPoint, current: number, previous: number) {
  const difference = current - previous;
  const higherIsBetter = key === "revenue" || key === "actualProfit";
  const ratio = previous === 0 ? null : difference / Math.abs(previous);
  return { difference, ratio, favorable: higherIsBetter ? difference > 0 : difference < 0 };
}

export function calculateProductionStatistics(records: ProductionRecord[], from = "", to = "") {
  const currencies = new Map<Currency, ProductionTotals>();
  const daily = from && to && Date.parse(to) - Date.parse(from) <= 31 * 86400000;
  let completed = 0;
  let included = 0;
  for (const { date, data } of records) {
    if (date < from || (to && date > to)) continue;
    completed++;
    if (!data) continue;
    included++;
    const { currency } = data;
    const group: ProductionTotals = currencies.get(currency) ?? {
      trend: new Map(), revenue: 0,
      currency, orders: 0, plannedCost: 0, actualCost: 0, plannedProfit: 0, actualProfit: 0,
      failureCost: 0, failureCount: 0, failureMinutes: 0, failureGrams: 0, reasons: new Map(),
    };
    group.orders++;
    group.plannedCost += data.plannedCost;
    group.plannedProfit += data.plannedProfit;
    const period = daily ? date : date.slice(0, 7);
    const point = group.trend.get(period) ?? { revenue: 0, actualCost: 0, actualProfit: 0, failureCount: 0, failureCost: 0 };
    for (const key of ["revenue", "actualCost", "actualProfit", "failureCost"] as const) {
      group[key] += data[key];
      point[key] += data[key];
    }
    group.failureCount += data.failures.length;
    point.failureCount += data.failures.length;
    group.trend.set(period, point);
    for (const failure of data.failures) {
      group.failureMinutes += failure.minutes;
      group.failureGrams += failure.grams;
      const label = failure.reason.trim();
      const key = label.toLowerCase();
      const reason = group.reasons.get(key) ?? { label, count: 0, cost: 0 };
      reason.count++;
      reason.cost += failure.cost;
      group.reasons.set(key, reason);
    }
    currencies.set(currency, group);
  }
  return { completed, included, groups: [...currencies.values()] };
}

export interface StatisticsPrint {
  print: ParsedPrint;
  costInputs: PrintCostInputs | null;
}

export interface PrintStatistics {
  printCount: number;
  printTimeSeconds: number;
  materialGrams: number;
  completedOrderValue: number;
  completedOrderValues: { currency: Currency; value: number }[];
  materials: { type: string; grams: number }[];
}

export function calculatePrintStatistics(
  prints: StatisticsPrint[],
  orders: PrintOrder[],
  settings: AppSettings
): PrintStatistics {
  const materials = new Map<string, { type: string; grams: number }>();
  const printsById = new Map(prints.map(({ print, costInputs }) => [print.id, { print, costInputs }]));
  let printTimeSeconds = 0;
  let materialGrams = 0;

  for (const { print } of prints) {
    const plates = print.plates?.length ? print.plates : [print.plate];
    for (const plate of plates) {
      printTimeSeconds += plate.totalPrintTimeSeconds;
      materialGrams += plate.totalWeightGrams;
      for (const filament of plate.filaments) {
        const key = filament.type.trim().toLocaleLowerCase();
        const existing = materials.get(key);
        if (existing) {
          existing.grams += filament.usedGramsTotal;
        } else {
          materials.set(key, { type: filament.type, grams: filament.usedGramsTotal });
        }
      }
    }
  }

  const completedOrderValues = new Map<Currency, number>([[settings.general.currency, 0]]);
  for (const order of orders) {
    if (order.status !== "completed") continue;
    if (order.calculation) {
      const { currency } = order.calculation;
      completedOrderValues.set(currency, (completedOrderValues.get(currency) ?? 0) +
        calculateOrderSnapshot(order.calculation).totals.totalPrice);
      continue;
    }
    for (const item of order.items) {
      const saved = printsById.get(item.printId);
      if (!saved) {
        throw new Error(`Auftrag ${order.id} verweist auf den nicht gefundenen Druck ${item.printId}.`);
      }
      const plates = saved.print.plates?.length ? saved.print.plates : [saved.print.plate];
      const inputs = {
        ...defaultCostInputs(settings),
        ...saved.costInputs,
        quantity: item.quantity,
      };
      const currency = settings.general.currency;
      completedOrderValues.set(currency, (completedOrderValues.get(currency) ?? 0) +
        calculateAllPlatesCost(plates, settings, inputs).totalPrice);
    }
  }

  return {
    printCount: prints.length,
    printTimeSeconds,
    materialGrams,
    completedOrderValue: completedOrderValues.get(settings.general.currency) ?? 0,
    completedOrderValues: [...completedOrderValues].map(([currency, value]) => ({ currency, value })),
    materials: [...materials.values()].sort((a, b) => b.grams - a.grams),
  };
}
