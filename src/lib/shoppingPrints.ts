import { defaultCostInputs } from "./costCalculator";
import { getPrint, getPrintCostInputs } from "./db";
import { needsReservation, type ShoppingPrint } from "./shoppingList";
import type { AppSettings, PrintOrder } from "./types";

export async function shoppingPrints(orders: PrintOrder[], settings: AppSettings) {
  const ids = new Set(orders.filter(needsReservation).flatMap((order) => order.items.map((item) => item.printId)));
  const prints = new Map<string, ShoppingPrint>();
  await Promise.all([...ids].map(async (id) => {
    const [print, saved] = await Promise.all([getPrint(id), getPrintCostInputs(id)]);
    if (!print) return;
    const inputs = { ...defaultCostInputs(settings), ...saved };
    prints.set(id, { plates: print.plates?.length ? print.plates : [print.plate], inputs });
  }));
  return prints;
}
