import assert from "node:assert/strict";
import { test } from "node:test";
import { alternativePrinters, calendarDay, downtimeIntervals, formatDuration, orderDurationSeconds, printerSuggestions, scheduleQueue, sortPrintQueue } from "./orderPlanning";
import type { PrintOrder } from "./types";

function order(overrides: Partial<PrintOrder>): PrintOrder {
  return {
    id: crypto.randomUUID(),
    customerName: "Test",
    status: "open",
    priority: "normal",
    dueDate: null,
    notes: "",
    items: [{ printId: "print-a", quantity: 1 }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("queue estimates multiply every saved print duration by its order quantity", () => {
  const planned = order({
    items: [{ printId: "print-a", quantity: 2 }, { printId: "print-b", quantity: 3 }],
  });
  assert.equal(orderDurationSeconds(planned, [
    { id: "print-a", durationSeconds: 900 },
    { id: "print-b", durationSeconds: 600 },
  ]), 3600);
  assert.equal(orderDurationSeconds(planned, [{ id: "print-a", durationSeconds: 900 }]), null);
});

test("initial queue order is due date then priority, manual positions override it", () => {
  const late = order({ dueDate: "2026-12-10", priority: "high" });
  const earlyNormal = order({ dueDate: "2026-12-01", priority: "normal" });
  const earlyHigh = order({ dueDate: "2026-12-01", priority: "high" });
  assert.deepEqual(sortPrintQueue([late, earlyNormal, earlyHigh]), [earlyHigh, earlyNormal, late]);
  assert.deepEqual(sortPrintQueue([
    { ...earlyHigh, queuePosition: 1 },
    { ...late, queuePosition: 0 },
  ]).map((entry) => entry.id), [late.id, earlyHigh.id]);
});

test("manual alternatives drop the old queue position and exclude slower or unavailable printers", () => {
  const now = new Date("2026-12-01T22:00:00").getTime();
  const hour = 3600000;
  const job = { ...order({ printerId: "a", queuePosition: 0, dueDate: "2026-12-01",
    plannedStart: new Date(now + hour).toISOString() }), durationSeconds: 3600 };
  const outage = (end: number | null) => downtimeIntervals([{ id: "repair", reason: "Repair",
    start: new Date(now).toISOString(), end: end === null ? null : new Date(now + end * hour).toISOString() }]);
  const [slot] = scheduleQueue([job], now, outage(3));
  const queued = { ...order({ printerId: "b", queuePosition: 1 }), durationSeconds: 7200 };
  const printers = [
    { id: "a", name: "A", intervals: [], queue: [] },
    { id: "b", name: "B", intervals: [], queue: [queued] },
    { id: "c", name: "C", intervals: outage(null), queue: [] },
    { id: "d", name: "D", intervals: outage(4), queue: [] },
    { id: "e", name: "E", intervals: [], queue: [] },
  ];
  assert.deepEqual(alternativePrinters(slot, printers, now).map(({ id, end, late }) => [id, end, late]),
    [["e", now + 2 * hour, false], ["b", now + 3 * hour, true]]);
  assert.deepEqual(alternativePrinters(scheduleQueue([job], now)[0], printers, now), []);
  assert.equal(alternativePrinters(scheduleQueue([job], now, outage(null))[0], printers, now)[0].id, "e");
});

test("duration formatting rounds up partial minutes", () => {
  assert.equal(formatDuration(1), "1m");
  assert.equal(formatDuration(3600), "1h");
  assert.equal(formatDuration(3661), "1h 2m");
  assert.equal(formatDuration(null), "unknown");
});

test("downtime shifts whole jobs through overlapping outages and deducts only the union from capacity", () => {
  const hour = 3600_000;
  const iso = (h: number) => new Date(h * hour).toISOString();
  const intervals = downtimeIntervals([
    { id: "b", reason: "Repair", start: iso(4), end: iso(6) },
    { id: "a", reason: "Service", start: iso(3), end: iso(5) },
    { id: "c", reason: "Cleaning", start: iso(7), end: iso(8) },
  ]);
  const job = { ...order({}), durationSeconds: 7200 };
  const queue = scheduleQueue([job, { ...job, id: "next" }], hour, intervals);
  assert.deepEqual(queue.map(({ start, end, shifted }) => [start, end, shifted]),
    [[hour, 3 * hour, false], [8 * hour, 10 * hour, true]]);
  assert.equal(calendarDay(queue, 0, 24 * hour, hour, intervals).free, 15 * 3600);
  assert.equal(calendarDay([], 0, 5 * hour, 4 * hour, intervals).free, 0);
});

test("open-ended downtime permits jobs that fit before it and blocks later jobs and recommendations", () => {
  const intervals = downtimeIntervals([{ id: "a", reason: "Repair", start: new Date(60000).toISOString(), end: null }]);
  const job = { ...order({}), durationSeconds: 60 };
  const queue = scheduleQueue([job, job, job], 0, intervals);
  assert.equal(queue[0].end, 60000);
  assert.equal(queue[1].start, null);
  assert.ok(queue[1].blocked && queue[2].blocked);
  assert.equal(calendarDay(queue, 0, 86400000, 0, intervals).free, 0);
  const printers = [{ id: "a", name: "Alpha", intervals }, { id: "b", name: "Beta" }];
  const choices = printerSuggestions([{ ...job, durationSeconds: 61 }], printers, 0).get(job.id);
  assert.deepEqual(choices?.map(({ id, end }) => [id, end]), [["b", 61000], ["a", null]]);
});

test("printer suggestions simulate queue insertion, preserve manual priorities and do not reserve other proposals", () => {
  const now = Date.parse("2026-12-24T08:00:00Z");
  const printers = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];
  const orders = [
    order({ id: "first", printerId: "a", queuePosition: 0, plannedStart: "2026-12-24T11:00:00Z" }),
    order({ id: "later", printerId: "b", dueDate: "2026-12-26" }),
    order({ id: "running", status: "in_progress", printerId: null }),
    order({ id: "urgent", printerId: null, dueDate: "2026-12-24" }),
    order({ id: "other", printerId: null, dueDate: "2026-12-25", plannedStart: "2026-12-24T08:30:00Z" }),
  ];
  const jobs = sortPrintQueue(orders).map((item) => ({ ...item, durationSeconds: 3600 }));
  const choices = printerSuggestions(jobs, printers, now);
  assert.deepEqual([...choices.keys()], ["urgent", "other"]);
  assert.deepEqual(choices.get("urgent")?.map(({ id, end }) => [id, end]),
    [["b", now + 3600_000], ["a", now + 5 * 3600_000]]);
  assert.equal(choices.get("other")?.[0].end, now + 5400_000);
  const assigned = jobs.map((job) => job.id === "urgent" ? { ...job, printerId: "b" } : job);
  assert.equal(printerSuggestions(assigned, printers, now).get("other")?.[0].end, now + 7200_000);
});

test("unknown queues are not recommended ahead of known finishes and ties keep printer order", () => {
  const printers = ["a", "b", "c"].map((id) => ({ id, name: id }));
  const blocked = { ...order({ printerId: "a" }), durationSeconds: null };
  const job = { ...order({ printerId: null }), durationSeconds: 60 };
  const choices = printerSuggestions([blocked, job], printers, 0).get(job.id);
  assert.deepEqual(choices?.map(({ id, end }) => [id, end]), [["b", 60000], ["c", 60000], ["a", null]]);
  assert.ok(printerSuggestions([{ ...job, durationSeconds: null }], printers, 0).get(job.id)?.every(({ end }) => end === null));
});

test("manual starts leave gaps, never overtake a job and flag a finish past the due day", () => {
  const now = new Date(2026, 11, 24, 20).getTime();
  const midnight = new Date(2026, 11, 25).getTime();
  const queue = scheduleQueue([
    { ...order({ plannedStart: new Date(2026, 11, 24, 22).toISOString(), dueDate: "2026-12-24" }), durationSeconds: 7200 },
    { ...order({ status: "in_progress", plannedStart: new Date(2026, 11, 24, 23).toISOString(), dueDate: "2026-12-24" }), durationSeconds: 3600 },
  ], now);
  assert.equal(queue[0].late, false);
  assert.equal(queue[1].start, midnight);
  assert.equal(queue[1].end, midnight + 3600_000);
  assert.ok(queue[1].conflict && queue[1].late);
  const today = calendarDay(queue, new Date(2026, 11, 24).getTime(), midnight, now);
  assert.equal(today.free, 7200);
  assert.equal(today.jobs.length, 1);
});

test("jobs crossing midnight split at day boundaries; unknown durations block subsequent forecasts", () => {
  const now = new Date(2026, 11, 24, 23).getTime();
  const midnight = new Date(2026, 11, 25).getTime();
  const queue = scheduleQueue([{ ...order({}), durationSeconds: 7200 }, { ...order({}), durationSeconds: null },
    { ...order({}), durationSeconds: 60 }], now);
  assert.equal(queue[2].start, null);
  const tomorrow = calendarDay(queue, midnight, new Date(2026, 11, 26).getTime(), now);
  assert.equal(tomorrow.jobs[0].start, midnight);
  assert.equal(tomorrow.jobs[0].end, midnight + 3600_000);
  assert.equal(tomorrow.free, null);
});
