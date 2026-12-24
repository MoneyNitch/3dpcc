import assert from "node:assert/strict";
import { test } from "node:test";
import { nextAccessorySort, sortAccessories } from "./accessorySort";
import type { AccessoryMaterial } from "./types";

const items: AccessoryMaterial[] = [
  { id: "a", name: "Teil 10", stockQuantity: 2, pricePerPack: 12, unitsPerPack: 6 },
  { id: "b", name: "Teil 2", stockQuantity: 10, pricePerPack: 3, unitsPerPack: 1 },
  { id: "c", name: "Anker", stockQuantity: 0, pricePerPack: 4, unitsPerPack: 4 },
];
const ids = (entries: AccessoryMaterial[]) => entries.map((item) => item.id);

test("sort selection cycles ascending, descending and off, and changing columns starts ascending", () => {
  const ascending = nextAccessorySort(null, "name");
  assert.deepEqual(ascending, { field: "name", direction: "asc" });
  const descending = nextAccessorySort(ascending, "name");
  assert.deepEqual(descending, { field: "name", direction: "desc" });
  assert.equal(nextAccessorySort(descending, "name"), null);
  assert.deepEqual(nextAccessorySort(descending, "stockQuantity"), { field: "stockQuantity", direction: "asc" });
});

test("sorting respects locale, numeric values and calculated unit cost without changing source order", () => {
  assert.deepEqual(ids(sortAccessories(items, { field: "name", direction: "asc" }, "de")), ["c", "b", "a"]);
  assert.deepEqual(ids(sortAccessories(items, { field: "stockQuantity", direction: "desc" }, "de")), ["b", "a", "c"]);
  assert.deepEqual(ids(sortAccessories(items, { field: "pricePerPack", direction: "asc" }, "de")), ["b", "c", "a"]);
  assert.deepEqual(ids(sortAccessories(items, { field: "unitsPerPack", direction: "desc" }, "de")), ["a", "c", "b"]);
  assert.deepEqual(ids(sortAccessories(items, { field: "costPerUnit", direction: "asc" }, "de")), ["c", "a", "b"]);
  assert.deepEqual(ids(sortAccessories(items, null, "de")), ["a", "b", "c"]);
  assert.deepEqual(ids(items), ["a", "b", "c"]);
});

test("equal values retain the original filtered order in either direction", () => {
  const equal = items.map((item) => ({ ...item, stockQuantity: 2 }));
  for (const direction of ["asc", "desc"] as const) {
    assert.deepEqual(ids(sortAccessories(equal, { field: "stockQuantity", direction }, "de")), ["a", "b", "c"]);
  }
  assert.deepEqual(ids(sortAccessories([items[0], items[2]], { field: "costPerUnit", direction: "asc" }, "de")), ["c", "a"]);
});
