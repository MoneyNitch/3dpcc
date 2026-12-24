import type { ParsedPrint, PrintOrder } from "./types";
import type { Downtime } from "./maintenance";
import type { ShoppingPrint } from "./shoppingList";
import { localDateKey } from "./orderFilters";

function plateDuration(plates: ParsedPrint["plate"][], quantity: number) {
  return plates.length && plates.every((plate) => plate.totalPrintTimeSeconds > 0)
    ? plates.reduce((sum, plate) => sum + plate.totalPrintTimeSeconds, 0) * quantity : null;
}

export function printDurations(prints: ParsedPrint[], quantities?: ReadonlyMap<string, number>) {
  return new Map(prints.map((print) => {
    const plates = print.plates?.length ? print.plates : [print.plate];
    return [print.id, plateDuration(plates, quantities?.get(print.id) ?? 1)];
  }));
}

export type CalendarJob = Pick<PrintOrder, "id" | "customerName" | "status" | "dueDate" | "printerId" | "updatedAt" | "plannedStart" | "createdAt" | "priority" | "queuePosition"> & PlannedPrint;

export function calendarJobs(orders: PrintOrder[], prints: Map<string, ShoppingPrint>): CalendarJob[] {
  const durations = new Map([...prints].map(([id, { plates, inputs }]) => [id, plateDuration(plates, inputs.quantity ?? 1)]));
  return sortPrintQueue(orders.filter(({ status }) => status === "open" || status === "in_progress")).map((order) => ({
    id: order.id, customerName: order.customerName, status: order.status, printerId: order.printerId, dueDate: order.dueDate,
    plannedStart: order.plannedStart, updatedAt: order.updatedAt, durationSeconds: orderDurationFromMap(order, durations),
    createdAt: order.createdAt, priority: order.priority, queuePosition: order.queuePosition,
  }));
}

export function downtimeIntervals(periods: Downtime[]) {
  return periods.map(({ id, reason, start, end }) => ({
    id, reason, start: Date.parse(start), end: end === null ? Infinity : Date.parse(end),
  })).sort((a, b) => a.start - b.start);
}
type Intervals = ReturnType<typeof downtimeIntervals>;

export function scheduleQueue(queue: CalendarJob[], now: number, intervals: Intervals = [], dayKey = localDateKey) {
  let cursor: number | null = now;
  let blocked = false;
  return queue.map((job) => {
    const requested = job.plannedStart ? Date.parse(job.plannedStart) : null;
    let start: number | null = cursor === null ? null : Math.max(cursor, requested ?? now);
    let shifted = false;
    if (intervals.some((period) => period.end === Infinity && period.start <= (start ?? Math.max(now, requested ?? now)))) {
      blocked = true;
      start = null;
    } else if (start !== null && job.durationSeconds !== null && job.durationSeconds > 0) {
      for (const interval of intervals) {
        if (interval.end <= start) continue;
        if (start + job.durationSeconds * 1000 <= interval.start) break;
        if (!Number.isFinite(interval.end)) {
          blocked = true;
          start = null;
          break;
        }
        start = interval.end;
        shifted = true;
      }
    }
    const conflict = requested !== null && start !== null && requested < start;
    const finish: number | null = start !== null && job.durationSeconds !== null && job.durationSeconds > 0
      ? start + job.durationSeconds * 1000 : null;
    cursor = finish !== null && finish < 8.64e15 ? finish : null;
    const late = !!job.dueDate && cursor !== null && dayKey(new Date(cursor - 1)) > job.dueDate;
    return { ...job, start, end: cursor, conflict, blocked, shifted, late };
  });
}

export function alternativePrinters(slot: ReturnType<typeof scheduleQueue>[number],
  printers: { id: string; name: string; intervals: Intervals; queue: CalendarJob[] }[], now: number) {
  if (!slot.blocked && !slot.late) return [];
  return printers.flatMap(({ id, name, queue, intervals }) => {
    if (id === slot.printerId) return [];
    // Changing printers clears the saved queue position.
    const moved = { ...slot, printerId: id, queuePosition: undefined };
    const target = sortPrintQueue([...queue, moved]);
    const candidate = scheduleQueue(target.slice(0, target.indexOf(moved) + 1), now, intervals).at(-1)!;
    return candidate.end !== null && (slot.end === null || candidate.end < slot.end)
      ? [{ id, name, end: candidate.end, late: candidate.late }] : [];
  }).sort((a, b) => a.end - b.end);
}

export function printerSuggestions(jobs: CalendarJob[], printers: { id: string; name: string; intervals?: Intervals }[], now: number) {
  const intervals = new Map(printers.map((printer) => [printer.id, printer.intervals]));
  const available = new Map<string, number | null>(printers.map(({ id }) => [id, now]));
  function estimate(job: CalendarJob, printerId: string) {
    const start = available.get(printerId);
    return start == null ? null : scheduleQueue([job], start, intervals.get(printerId))[0].end;
  }
  function compare(job: CalendarJob) {
    return printers.map(({ id, name }) => ({ id, name, end: estimate(job, id) }))
      .sort((a, b) => (a.end ?? Infinity) - (b.end ?? Infinity));
  }
  const suggestions = new Map<string, ReturnType<typeof compare>>();
  // Jobs already follow sortPrintQueue. Only assigned predecessors occupy a printer.
  for (const job of jobs) {
    if (job.printerId) {
      available.set(job.printerId, estimate(job, job.printerId));
    } else if (job.status === "open" && printers.length) {
      suggestions.set(job.id, compare(job));
    }
  }
  return suggestions;
}

export function calendarDay(queue: ReturnType<typeof scheduleQueue>, start: number, end: number, now: number, intervals: Intervals = []) {
  const jobs = queue.flatMap((job) => job.start !== null && job.end !== null && job.start < end && job.end > start
    ? [{ ...job, start: Math.max(start, job.start), end: Math.min(end, job.end) }] : []);
  const busy = jobs.reduce((total, job) => total + job.end - job.start, 0);
  const outages = intervals.flatMap((period) => period.start < end && period.end > start
    ? [{ ...period, start: Math.max(start, period.start), end: Math.min(end, period.end) }] : []);
  let unavailable = 0;
  let through = Math.max(start, now);
  for (const period of outages) {
    unavailable += Math.max(0, period.end - Math.max(period.start, through));
    through = Math.max(through, period.end);
  }
  const unknown = queue.some((job) => job.start !== null && job.start < end && job.end === null);
  const free = unknown ? null : Math.max(0, end - Math.max(start, now) - busy - unavailable) / 1000;
  return { jobs, free, outages };
}

export interface PlannedPrint {
  id: string;
  durationSeconds: number | null;
}

export function orderDurationSeconds(order: PrintOrder, prints: PlannedPrint[]): number | null {
  const durationById = new Map(prints.map((print) => [print.id, print.durationSeconds]));
  return orderDurationFromMap(order, durationById);
}

export function orderDurationFromMap(order: PrintOrder, durationById: ReadonlyMap<string, number | null>): number | null {
  let total = 0;
  for (const item of order.items) {
    const duration = durationById.get(item.printId);
    if (duration === undefined || duration === null || !Number.isFinite(duration) || duration < 0) return null;
    total += duration * item.quantity;
  }
  return Number.isFinite(total) ? total : null;
}

const priorityRank = { low: 0, normal: 1, high: 2 } as const;

export function sortPrintQueue<T extends Pick<PrintOrder, "queuePosition" | "dueDate" | "priority" | "createdAt">>(orders: T[]): T[] {
  return [...orders].sort((left, right) => {
    if (left.queuePosition !== undefined && right.queuePosition !== undefined &&
      left.queuePosition !== right.queuePosition) {
      return left.queuePosition - right.queuePosition;
    }
    if (left.queuePosition !== undefined && right.queuePosition === undefined) return -1;
    if (left.queuePosition === undefined && right.queuePosition !== undefined) return 1;
    const due = (left.dueDate ?? "9999-12-31").localeCompare(right.dueDate ?? "9999-12-31");
    if (due) return due;
    const priority = priorityRank[right.priority ?? "normal"] - priorityRank[left.priority ?? "normal"];
    if (priority) return priority;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "unknown";
  const wholeMinutes = Math.ceil(seconds / 60);
  const hours = Math.floor(wholeMinutes / 60);
  const minutes = wholeMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}
