import { ApiError } from "./api/http";
import type { ExtraCostItem } from "./types";

export function consumptionKey(source: "print" | "order", sourceId: string, accessoryId: string) {
  return `consumption:${source}:${sourceId}:${accessoryId}`;
}

export function addAccessoryUsage(usage: Map<string, number>, items: ExtraCostItem[], multiplier: number) {
  for (const item of items) {
    if (!item.accessoryId) continue;
    const quantity = item.quantity * multiplier;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new ApiError(400, "validation_error", "Zubehörmengen müssen positive ganze Zahlen sein.");
    }
    const total = (usage.get(item.accessoryId) ?? 0) + quantity;
    if (!Number.isSafeInteger(total) || total > 1_000_000_000) {
      throw new ApiError(400, "stock_limit", "Der Zubehörverbrauch überschreitet die zulässige Höchstmenge.");
    }
    usage.set(item.accessoryId, total);
  }
}
