import { externalSpoolKey, type ExternalSpool } from "./externalFilaments";
import type { AccessoryMaterial, AccessoryStockMovement, MaterialBooking } from "./types";

export function usageStart(now: Date, days: number) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
}

export function inventoryUsage(movements: AccessoryStockMovement[], bookings: MaterialBooking[], now: Date,
  periods: number[], spoolKey: (booking: MaterialBooking) => string) {
  const windows = periods.map((days) => ({
    days, start: usageStart(now, days),
    usage: new Map<string, number>(),
  }));
  function record(key: string, at: string, amount: number) {
    const time = Date.parse(at);
    for (const { start, usage } of windows) {
      if (time >= start && time <= now.getTime()) usage.set(key, (usage.get(key) ?? 0) + amount);
    }
  }
  for (const movement of movements) {
    if (movement.kind === "consumption") record(`part:${movement.accessoryId}`, movement.createdAt, -movement.quantity);
  }
  for (const booking of bookings) {
    if (booking.status !== "confirmed") continue;
    record(spoolKey(booking), booking.createdAt, booking.kind === "reversal" ? -booking.grams : booking.grams);
  }
  return windows;
}

export function inventoryStatistics(catalog: AccessoryMaterial[], spools: ExternalSpool[],
  movements: AccessoryStockMovement[], bookings: MaterialBooking[], now: Date) {
  const windows = inventoryUsage(movements, bookings, now, [30, 90, 365], (booking) =>
    externalSpoolKey({ provider: booking.provider, sourceUrl: booking.sourceUrl, id: booking.spoolId }));
  function row(key: string, id: string, name: string, filament: boolean, stock: number | null, value: number | null) {
    const forecasts = windows.map(({ days, usage }) => {
      const used = usage.get(key) ?? 0;
      return { days, used, remaining: stock !== null && used > 0 ? stock * days / used : null };
    });
    return { id, name, filament, stock, value, forecasts };
  }
  const parts = catalog.map((item) => row(`part:${item.id}`, item.id, item.name, false, item.stockQuantity,
    item.stockQuantity * item.pricePerPack / item.unitsPerPack));
  const reels = spools.map((spool) => row(externalSpoolKey(spool), `${spool.provider}-${spool.id}`,
    `${spool.name} · ${spool.provider === "spoolman" ? "Spoolman" : "FilaMan"} #${spool.id}`, true,
    spool.remainingGrams, spool.remainingGrams === null || spool.pricePerKg === null ? null : spool.remainingGrams * spool.pricePerKg / 1000));
  const rows = [...parts, ...reels];
  const sum = (items: typeof rows) => items.reduce((total, item) => total + (item.value ?? 0), 0);
  return { rows, accessories: sum(parts), filament: sum(reels), unknown: rows.filter((item) => item.value === null).length };
}
