import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMaintenance, emptyMaintenance, maintenanceDue } from "./maintenance";

test("hours and calendar intervals trigger independently, and completion resets both", () => {
  const initial = { ...emptyMaintenance("printer"), startHours: 50 };
  const created = applyMaintenance(initial, { action: "task", name: "Grease", hours: 10, days: 2 }, 5, "2024-02-28");
  assert.ok(created);
  const task = created.tasks[0];
  assert.deepEqual(maintenanceDue(task, 64, "2024-02-29"), { nextHours: 65, nextDate: "2024-03-01", due: false });
  assert.equal(maintenanceDue(task, 65, "2024-02-29").due, true);
  assert.equal(maintenanceDue(task, 60, "2024-03-01").due, true);
  const done = applyMaintenance(created, { action: "complete", id: task.id, note: "Rails" }, 17, "2024-03-01");
  assert.ok(done);
  assert.deepEqual(maintenanceDue(done.tasks[0], 67, "2024-03-01"), { nextHours: 77, nextDate: "2024-03-03", due: false });
  const edited = applyMaintenance(done, { action: "task", id: task.id, name: "Rails", hours: null, days: 3 }, 30, "2024-03-02");
  assert.ok(edited);
  assert.deepEqual(maintenanceDue(edited.tasks[0], 88, "2024-03-03"), { nextHours: null, nextDate: "2024-03-04", due: false });
  const removed = applyMaintenance(edited, { action: "remove", id: task.id }, 30, "2024-03-02");
  assert.ok(removed);
  assert.deepEqual(removed.tasks, []);
  assert.deepEqual(removed.history, [{ taskId: task.id, name: "Grease", hours: 67, date: "2024-03-01", note: "Rails" }]);
});
