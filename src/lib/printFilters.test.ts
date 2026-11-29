import assert from "node:assert/strict";
import { test } from "node:test";
import { filterPrints } from "./printFilters";
import type { ParsedPrint } from "./types";

test("print search matches display and file names and can include archived prints", () => {
  const plate: ParsedPrint["plate"] = {
    totalWeightGrams: 0, printTimeSeconds: 0, totalPrintTimeSeconds: 0, layerCount: 0,
    nozzleDiameterMm: null, printerModelId: null, bedType: null, filaments: [],
    objects: [], categoryTotals: [], categoryByFilament: [], thumbnailBase64: null,
  };
  const old: ParsedPrint = { id: "1", fileName: "holder.gcode.3mf", displayName: "Handy", createdAt: "", plate };
  const archived: ParsedPrint = { ...old, id: "2", fileName: "other.3mf", archived: true };
  assert.deepEqual(filterPrints([old, archived], " HANDY ", false), [old]);
  assert.deepEqual(filterPrints([old, archived], "GCODE", true), [old]);
  assert.deepEqual(filterPrints([old, archived], "", true), [old, archived]);
  assert.deepEqual(filterPrints([old, archived], "missing", true), []);
});
