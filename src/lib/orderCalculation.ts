import { z } from "zod";
import { CURRENCY_CODES } from "./currency";
import { calculateAllPlatesCost, defaultCostInputs, profitAmount, validProfitRate } from "./costCalculator";
import type { AppSettings, ParsedPrint, PrintCostInputs, PrintOrder } from "./types";

const amount = z.number().finite().min(0).max(1_000_000_000);
const percent = z.number().finite().min(0).max(100);

export const orderActualsSchema = z.strictObject({
  materialTotal: amount,
  extraCostsTotal: amount,
  energyCost: amount,
  machineCost: amount,
  laborCost: amount,
  packagingCost: amount,
  shippingCost: amount,
  failures: z.array(z.strictObject({
    reason: z.string().trim().min(1).max(200),
    minutes: amount,
    grams: amount,
    cost: amount,
  })).max(100),
});
export type OrderActuals = z.infer<typeof orderActualsSchema>;

type OrderTotals = ReturnType<typeof calculateOrderSnapshot>["totals"];

export function plannedCosts(totals: OrderTotals): OrderActuals {
  const { materialTotal, extraCostsTotal, energyCost, machineCost, laborCost, packagingCost, shippingCost } = totals;
  return { materialTotal, extraCostsTotal, energyCost, machineCost, laborCost, packagingCost, shippingCost, failures: [] };
}

export function compareOrderCosts(totals: OrderTotals, actuals: OrderActuals) {
  const failureCost = actuals.failures.reduce((sum, failure) => sum + failure.cost, 0);
  const actualCost = actuals.materialTotal + actuals.extraCostsTotal + actuals.energyCost +
    actuals.machineCost + actuals.laborCost + actuals.packagingCost + actuals.shippingCost + failureCost;
  const revenue = totals.priceBeforeVat - totals.quantityDiscountAmount;
  return {
    failureCost, actualCost, difference: actualCost - totals.subtotal,
    plannedProfit: revenue - totals.subtotal, actualProfit: revenue - actualCost,
  };
}

export const orderCalculationInputsSchema = z.strictObject({
  laborMinutes: amount,
  packagingCost: amount,
  shippingCost: amount,
  marginPercent: amount,
  profitMode: z.enum(["markup", "margin"]).optional(),
  targetTotalPrice: amount.optional(),
  vatPercent: percent,
  discountPercent: percent,
}).refine(validProfitRate, { path: ["marginPercent"], message: "Profit margin must be below 100%." })
  .refine(({ targetTotalPrice, discountPercent }) => !targetTotalPrice || discountPercent < 100, {
    path: ["targetTotalPrice"], message: "A positive target price requires a discount below 100%.",
  });

export const orderItemCostsSchema = z.strictObject({
  printId: z.uuid(),
  materialCost: amount,
  extraCost: amount,
  energyCost: amount,
  machineCost: amount,
});

export const orderCalculationSnapshotSchema = z.strictObject({
  version: z.literal(1),
  savedAt: z.iso.datetime(),
  currency: z.enum(CURRENCY_CODES),
  laborRatePerHour: amount,
  inputs: orderCalculationInputsSchema,
  items: z.array(orderItemCostsSchema.extend({
    printName: z.string().min(1).max(2000),
    quantity: z.number().int().positive().max(1_000_000),
  })).min(1).max(100).refine((items) => new Set(items.map((item) => item.printId)).size === items.length),
});

export type OrderCalculationInputs = z.infer<typeof orderCalculationInputsSchema>;
export type OrderCalculationSnapshot = z.infer<typeof orderCalculationSnapshotSchema>;
export type OrderItemCosts = z.infer<typeof orderItemCostsSchema>;

export function createOrderCalculation(
  order: PrintOrder,
  sources: { print: ParsedPrint; costInputs: PrintCostInputs | null }[],
  settings: AppSettings,
): OrderCalculationSnapshot {
  const byId = new Map(sources.map((source) => [source.print.id, source]));
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    currency: settings.general.currency,
    laborRatePerHour: settings.costs.laborRatePerHour,
    inputs: {
      laborMinutes: settings.costs.defaultLaborMinutes,
      packagingCost: settings.costs.packagingCost,
      shippingCost: 0,
      marginPercent: settings.costs.marginPercent,
      profitMode: "markup",
      vatPercent: settings.costs.vatPercent,
      discountPercent: 0,
    },
    items: order.items.map((item) => {
      const source = byId.get(item.printId);
      if (!source) throw new Error(`Missing print ${item.printId} for order ${order.id}.`);
      const result = calculateAllPlatesCost(source.print.plates ?? [source.print.plate], settings, {
        ...defaultCostInputs(settings),
        ...source.costInputs,
        quantity: 1,
        laborMinutes: 0,
        packagingCost: 0,
        marginPercent: 0,
        vatPercent: 0,
        quantityDiscountPercent: 0,
      });
      return {
        printId: item.printId,
        printName: source.print.displayName ?? source.print.fileName,
        quantity: item.quantity,
        materialCost: result.materialTotal,
        extraCost: result.extraCostsTotal,
        energyCost: result.energyCost,
        machineCost: result.machineCost,
      };
    }),
  };
}

export function orderCalculationMatchesItems(order: PrintOrder, snapshot: OrderCalculationSnapshot): boolean {
  return order.items.length === snapshot.items.length && order.items.every((item) =>
    snapshot.items.some((saved) => saved.printId === item.printId && saved.quantity === item.quantity));
}

export function calculateOrderSnapshot(snapshot: OrderCalculationSnapshot) {
  const { inputs } = snapshot;
  const items = snapshot.items.map((item) => ({
    printId: item.printId,
    printName: item.printName,
    quantity: item.quantity,
    totalPrice: (item.materialCost + item.extraCost + item.energyCost + item.machineCost) * item.quantity,
  }));
  const materialTotal = snapshot.items.reduce((sum, item) => sum + item.materialCost * item.quantity, 0);
  const extraCostsTotal = snapshot.items.reduce((sum, item) => sum + item.extraCost * item.quantity, 0);
  const energyCost = snapshot.items.reduce((sum, item) => sum + item.energyCost * item.quantity, 0);
  const machineCost = snapshot.items.reduce((sum, item) => sum + item.machineCost * item.quantity, 0);
  const laborCost = inputs.laborMinutes / 60 * snapshot.laborRatePerHour;
  const subtotal = materialTotal + extraCostsTotal + energyCost + machineCost +
    laborCost + inputs.packagingCost + inputs.shippingCost;
  const target = inputs.targetTotalPrice;
  const reverse = target !== undefined && inputs.discountPercent < 100;
  const targetNet = reverse ? target / (1 + inputs.vatPercent / 100) : undefined;
  const targetBeforeDiscount = targetNet !== undefined
    ? targetNet / (1 - inputs.discountPercent / 100)
    : undefined;
  const marginAmount = targetBeforeDiscount !== undefined
    ? targetBeforeDiscount - subtotal
    : profitAmount(subtotal - inputs.shippingCost, inputs);
  const priceBeforeVat = targetBeforeDiscount ?? subtotal + marginAmount;
  const quantityDiscountAmount = priceBeforeVat * inputs.discountPercent / 100;
  const vatAmount = (targetNet ?? priceBeforeVat - quantityDiscountAmount) * inputs.vatPercent / 100;
  return {
    items,
    totals: {
      materialTotal, extraCostsTotal, energyCost, machineCost, laborCost,
      packagingCost: inputs.packagingCost,
      shippingCost: inputs.shippingCost,
      subtotal, marginAmount, priceBeforeVat, quantityDiscountAmount, vatAmount,
      totalPrice: reverse ? target : priceBeforeVat - quantityDiscountAmount + vatAmount,
    },
  };
}
