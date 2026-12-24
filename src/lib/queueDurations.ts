import { getPrintCostInputs } from "./db";
import { printDurations } from "./orderPlanning";
import type { ParsedPrint } from "./types";

export async function queueDurations(prints: ParsedPrint[]) {
  const quantities = new Map(await Promise.all(prints.map(async ({ id }) =>
    [id, (await getPrintCostInputs(id))?.quantity ?? 1] as const)));
  return printDurations(prints, quantities);
}
