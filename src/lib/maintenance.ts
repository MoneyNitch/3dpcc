import { z } from "zod";
import { orderDurationFromMap, printDurations } from "./orderPlanning";
import type { ParsedPrint, PrintOrder } from "./types";

const hours = z.number().nonnegative().finite();
const taskFields = {
  name: z.string().trim().min(1).max(120),
  hours: z.number().positive().max(1_000_000).nullable(),
  days: z.number().int().positive().max(36500).nullable(),
};
function hasInterval(task: { hours: number | null; days: number | null }) {
  return task.hours !== null || task.days !== null;
}
const taskSchema = z.strictObject({
  ...taskFields, id: z.uuid(), sinceDate: z.iso.date(), sinceHours: hours,
}).refine(hasInterval);
const downtimeFields = { reason: taskFields.name, start: z.iso.datetime(), end: z.iso.datetime().nullable() };
function validPeriod(period: { start: string; end: string | null }) {
  return period.end === null || Date.parse(period.end) > Date.parse(period.start);
}
const downtime = z.strictObject({ id: z.uuid(), ...downtimeFields }).refine(validPeriod);
export type Downtime = z.infer<typeof downtime>;
export const maintenanceSchema = z.strictObject({
  printerId: z.string().min(1).max(100),
  revision: z.number().int().nonnegative(),
  startHours: hours.max(1_000_000),
  downtimes: z.array(downtime).refine((items) => new Set(items.map((item) => item.id)).size === items.length).optional(),
  tasks: z.array(taskSchema).refine((tasks) => new Set(tasks.map((task) => task.id)).size === tasks.length),
  history: z.array(z.strictObject({
    taskId: z.uuid(), name: taskFields.name, date: z.iso.date(), hours, note: z.string().trim().max(500),
  })),
});
export type Maintenance = z.infer<typeof maintenanceSchema>;
export const maintenanceAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("downtime"), id: z.uuid().optional(), ...downtimeFields }).refine(validPeriod),
  z.strictObject({ action: z.literal("release"), id: z.uuid() }),
  z.strictObject({ action: z.literal("deleteDowntime"), id: z.uuid() }),
  z.strictObject({ action: z.literal("start"), startHours: maintenanceSchema.shape.startHours }),
  z.strictObject({ action: z.literal("task"), id: z.uuid().optional(), ...taskFields }).refine(hasInterval),
  z.strictObject({ action: z.literal("complete"), id: z.uuid(), note: z.string().trim().max(500) }),
  z.strictObject({ action: z.literal("remove"), id: z.uuid() }),
]);
export type MaintenanceAction = z.infer<typeof maintenanceAction>;

export function emptyMaintenance(printerId: string): Maintenance {
  return { printerId, revision: 0, startHours: 0, tasks: [], history: [] };
}

export function operatingHours(orders: PrintOrder[], prints: ParsedPrint[]) {
  const durations = printDurations(prints);
  const meters = new Map<string, { seconds: number; missing: number }>();
  for (const order of orders) {
    if (order.status !== "completed" || !order.printerId) continue;
    const meter = meters.get(order.printerId) ?? { seconds: 0, missing: 0 };
    const duration = orderDurationFromMap(order, durations);
    if (duration === null) meter.missing++;
    else meter.seconds += duration;
    for (const failure of order.actuals?.failures ?? []) meter.seconds += failure.minutes * 60;
    meters.set(order.printerId, meter);
  }
  return meters;
}

export function maintenanceDue(task: Maintenance["tasks"][number], reading: number, today: string) {
  const nextHours = task.hours === null ? null : task.sinceHours + task.hours;
  const nextDate = task.days === null ? null
    : new Date(Date.parse(task.sinceDate) + task.days * 86400000).toISOString().slice(0, 10);
  return { nextHours, nextDate, due: (nextHours !== null && reading >= nextHours) || (nextDate !== null && today >= nextDate) };
}

export function applyMaintenance(current: Maintenance, action: MaintenanceAction, automaticHours: number, today: string): Maintenance | null {
  const next = { ...current, revision: current.revision + 1 };
  if (action.action === "downtime" || action.action === "release" || action.action === "deleteDowntime") {
    const periods = current.downtimes ?? [];
    const existing = periods.find((item) => item.id === action.id);
    if (action.id && !existing) return null;
    const downtimes = periods.filter((item) => item.id !== action.id);
    if (action.action === "downtime") {
      if (!validPeriod(action)) return null;
      downtimes.push({ id: action.id ?? crypto.randomUUID(), reason: action.reason, start: action.start, end: action.end });
    } else if (action.action === "release") {
      const end = new Date().toISOString();
      if (!existing || Date.parse(existing.start) >= Date.parse(end) || (existing.end && Date.parse(existing.end) <= Date.parse(end))) return null;
      downtimes.push({ ...existing, end });
    }
    return { ...next, downtimes: downtimes.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) };
  }
  if (action.action === "start") return { ...next, startHours: action.startHours };
  const baseline = { sinceHours: current.startHours + automaticHours, sinceDate: today };
  const task = current.tasks.find((item) => item.id === action.id);
  if (action.action === "task" && !action.id) {
    const created = { id: crypto.randomUUID(), name: action.name, hours: action.hours, days: action.days, ...baseline };
    return { ...next, tasks: [...current.tasks, created] };
  }
  if (!task) return null;
  if (action.action === "remove") return { ...next, tasks: current.tasks.filter((item) => item.id !== task.id) };
  if (action.action === "complete") {
    next.history = [{ taskId: task.id, name: task.name, date: today, hours: baseline.sinceHours, note: action.note }, ...current.history];
  }
  const updated = action.action === "task"
    ? { ...task, name: action.name, hours: action.hours, days: action.days }
    : { ...task, ...baseline };
  return { ...next, tasks: current.tasks.map((item) => item.id === task.id ? updated : item) };
}
