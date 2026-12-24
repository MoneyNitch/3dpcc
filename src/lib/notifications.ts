import { maintenanceDue, operatingHours } from "./maintenance";
import { isOrderOverdue } from "./orderFilters";
import { downtimeIntervals, scheduleQueue, type CalendarJob } from "./orderPlanning";
import type { inventoryStatistics } from "./inventoryStatistics";
import type { PurchaseDeadline } from "./purchaseDeadlines";
import { filamentPurchaseName } from "./purchasing";
import type { AppSettings, ParsedPrint, PrintOrder } from "./types";

export type ActiveNotice =
  | { kind: "order"; id: string; name: string; date: string }
  | { kind: "schedule"; id: string; name: string; printer: string; blocked: boolean }
  | { kind: "maintenance"; id: string; name: string; printerId: string; printer: string }
  | { kind: "reorder"; id: string; name: string; days: number; filament: boolean }
  | { kind: "deadline"; id: string; name: string; date: string; supplier?: string }
  | { kind: "stock"; id: string; name: string; stock: number; minimum: number };

export function activeNotices(settings: AppSettings, orders: PrintOrder[], prints: ParsedPrint[],
  access: { orders: boolean; settings: boolean }, orderDay: string, serviceDay: string,
  inventory?: ReturnType<typeof inventoryStatistics>, deadlines: PurchaseDeadline[] = [],
  schedule?: { jobs: CalendarJob[]; now: number; dayKey: (date: Date) => string }) {
  const notices: ActiveNotice[] = [];
  if (access.orders && settings.features.orders) {
    for (const order of orders) {
      if (order.dueDate && isOrderOverdue(order, orderDay)) {
        notices.push({ kind: "order", id: order.id, name: order.customerName, date: order.dueDate });
      }
    }
    if (schedule) {
      for (const printer of settings.printers) {
        const periods = settings.maintenance.find((row) => row.printerId === printer.id)?.downtimes ?? [];
        const jobs = schedule.jobs.filter((job) => job.printerId === printer.id);
        for (const job of scheduleQueue(jobs, schedule.now, downtimeIntervals(periods), schedule.dayKey)) {
          if ((!job.late && !job.blocked) || (job.dueDate && job.dueDate < orderDay)) continue;
          notices.push({ kind: "schedule", id: job.id, name: job.customerName, printer: printer.name, blocked: job.blocked });
        }
      }
    }
  }
  if (access.settings) {
    const meters = operatingHours(orders, prints);
    for (const printer of settings.printers) {
      const state = settings.maintenance.find((row) => row.printerId === printer.id);
      if (!state) continue;
      const reading = state.startHours + (meters.get(printer.id)?.seconds ?? 0) / 3600;
      for (const task of state.tasks) {
        if (maintenanceDue(task, reading, serviceDay).due) {
          notices.push({ kind: "maintenance", id: task.id, name: task.name, printerId: printer.id, printer: printer.name });
        }
      }
    }
    const lowStock = new Set<string>();
    for (const item of settings.accessoryMaterials) {
      const minimum = item.minimumStock ?? 0;
      if (item.stockQuantity <= minimum) {
        lowStock.add(item.id);
        notices.push({ kind: "stock", id: item.id, name: item.name, stock: item.stockQuantity, minimum });
      }
    }
    const due = new Set<string>();
    for (const entry of deadlines) {
      if (!access.orders || !settings.features.orders || entry.date > serviceDay) continue;
      if (entry.accessoryId && lowStock.has(entry.accessoryId)) continue;
      due.add(entry.id);
      notices.push({ kind: "deadline", id: entry.id, name: entry.name, date: entry.date, supplier: entry.supplier });
    }
    for (const row of inventory?.rows ?? []) {
      if (!row.filament && lowStock.has(row.id)) continue;
      if (due.has(row.filament ? `filament-${filamentPurchaseName(row.name).toLowerCase()}` : `part-${row.id}`)) continue;
      const remaining = row.forecasts.find((forecast) => forecast.days === 90)?.remaining;
      if (remaining != null && remaining <= 14) {
        notices.push({ kind: "reorder", id: row.id, name: row.name, days: Math.ceil(remaining), filament: row.filament });
      }
    }
  }
  return notices;
}
