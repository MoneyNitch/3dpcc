import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

test("accessory catalog, stock, label persistence and stale Settings saves stay consistent", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pcc-accessory-labels-"));
  const requireModule = createRequire(import.meta.url);
  const url = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);
  const script = `
    import assert from "node:assert/strict";
    import { NextRequest } from ${JSON.stringify(pathToFileURL(requireModule.resolve("next/server")).href)};
    import * as db from ${url("./db/index.ts")};
    import * as catalog from ${url("../app/api/accessories/route.ts")};
    import * as notifications from ${url("../app/api/notifications/route.ts")};
    import * as stock from ${url("../app/api/accessory-stock/route.ts")};
    import * as purchasing from ${url("../app/api/purchasing/route.ts")};
    import { incomingAccessories } from ${url("./purchasing.ts")};
    import { shoppingList } from ${url("./shoppingList.ts")};
    import * as labels from ${url("../app/api/labels/route.ts")};
    import * as templates from ${url("../app/api/label-templates/route.ts")};
    import * as settingsRoute from ${url("../app/api/settings/route.ts")};
    import { createLabelTemplate } from ${url("./labelTemplates.ts")};
    const request = (method, body) => new NextRequest("http://localhost/api/test", {
      method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
    });
    const staleSettings = await db.getSettings();
    const input = {name: "Fixture clips", pricePerPack: 10, unitsPerPack: 20};
    const created = await catalog.POST(request("POST", {action:"create", item:input}));
    assert.equal(created.status, 200);
    const item = (await created.json()).accessories[0];
    assert.equal(item.stockQuantity, 0);
    const alerts = async () => (await notifications.GET(request("GET"))).json();
    assert.equal((await alerts())[0].minimum, 0);
    assert.equal(item.numericId, 1);
    const receipt = await stock.POST(request("POST", {action:"receipt", accessoryId:item.id, quantity:50}));
    assert.equal(receipt.status, 200);
    assert.deepEqual(await alerts(), []);
    const expected = {...input, name:"Changed clips", minimumStock:50};
    const edit = await catalog.POST(request("POST", {action:"update", id:item.id, item:expected, expected:input}));
    assert.equal(edit.status, 200);
    assert.equal((await edit.json()).accessories[0].stockQuantity, 50);
    assert.equal((await catalog.POST(request("POST", {action:"update", id:item.id, item:input, expected:input}))).status, 409);
    assert.deepEqual(await alerts(), [{ kind:"stock", id:item.id, name:expected.name, stock:50, minimum:50 }]);
    assert.equal((await catalog.POST(request("POST", {action:"update", id:item.id, item:input, expected:{...expected,minimumStock:49}}))).status, 409);
    assert.equal((await catalog.POST(request("POST", {action:"delete", id:item.id, expected}))).status, 409);
    const template = createLabelTemplate("fixture", "Fixture label");
    const saved = await templates.PUT(request("PUT", {templates:[template], expected:[]}));
    assert.equal(saved.status, 200);
    assert.equal((await templates.PUT(request("PUT", {templates:[], expected:[]}))).status, 409);
    const preview = await labels.POST(request("POST", {accessoryId:item.id, template}));
    assert.equal(preview.status, 200);
    assert.match((await preview.json()).svg, /width="70mm"/);
    const staleSave = await settingsRoute.PUT(request("PUT", staleSettings));
    assert.equal(staleSave.status, 200);
    db.resetStoreCache();
    let persisted = await db.getSettings();
    assert.equal(persisted.accessoryMaterials[0].name, "Changed clips");
    assert.equal(persisted.accessoryMaterials[0].stockQuantity, 50);
    assert.equal(persisted.accessoryMaterials[0].minimumStock, 50);
    assert.equal(persisted.accessoryMaterials[0].numericId, 1);
    assert.equal(persisted.nextAccessoryNumber, 2);
    assert.deepEqual(persisted.labelTemplates, [template]);
    const correction = await stock.POST(request("POST", {action:"adjustment", accessoryId:item.id, quantity:-50}));
    assert.equal(correction.status, 200);
    assert.equal((await catalog.POST(request("POST", {action:"delete", id:item.id, expected}))).status, 200);
    assert.equal((await db.getSettings()).accessoryMaterials.length, 0);
    assert.deepEqual(await alerts(), []);
    assert.equal((await db.listAccessoryStockMovements()).length, 2);
    await settingsRoute.PUT(request("PUT", staleSettings));
    const replacements = await Promise.all([1, 2].map(() => catalog.POST(request("POST", {action:"create", item:input}))));
    assert.ok(replacements.every((response) => response.status === 200));
    db.resetStoreCache();
    assert.deepEqual((await db.getSettings()).accessoryMaterials.map((entry) => entry.numericId), [2, 3]);
    const batch = await catalog.POST(request("POST", {
      action: "createMany",
      items: [
        { name: "Batch bolts", pricePerPack: 4, unitsPerPack: 10, stockQuantity: 25 },
        { name: "Batch washers", pricePerPack: 2, unitsPerPack: 50, stockQuantity: 0 },
      ],
    }));
    assert.equal(batch.status, 200);
    const batchItems = (await batch.json()).accessories.slice(-2);
    assert.deepEqual(batchItems.map((entry) => [entry.name, entry.stockQuantity, entry.numericId]), [
      ["Batch bolts", 25, 4],
      ["Batch washers", 0, 5],
    ]);
    const buy = async (revision, action) => (await purchasing.POST(request("POST", {revision, action}))).status;
    assert.equal(await buy(0, {action:"supplier", name:"Vendor", contact:"Depot"}), 200);
    const supplierId = (await db.getPurchasing()).suppliers[0].id;
    const washers = batchItems[1];
    const line = {accessoryId:washers.id, name:washers.name, units:50, quantity:2, price:3.5};
    const purchase = {action:"order", supplierId, currency:staleSettings.general.currency, reference:"PO-01",
      lines:[line, {accessoryId:null, name:"PLA", quantity:1000, units:1, price:18}]};
    assert.equal(await buy(1, purchase), 200);
    const id = (await db.getPurchasing()).orders[0].id;
    const receive = (quantities) => ({action:"receive", id, quantities});
    const before = (await db.listAccessoryStockMovements()).length;
    assert.equal(await buy(2, receive([0,0])), 400);
    assert.equal(await buy(2, receive([25,1001])), 409);
    assert.equal(await buy(2, {action:"supplier", id:supplierId, name:"Renamed", contact:""}), 200);
    await db.updateSettings((current) => ({...current, accessoryMaterials:current.accessoryMaterials.map((part) =>
      part.id === washers.id ? {...part, unitsPerPack:20, minimumStock:110} : part)}));
    assert.deepEqual((await Promise.all([buy(3, receive([25,0])), buy(3, receive([25,0]))])).sort(), [200,409]);
    db.resetStoreCache();
    const part = async () => (await db.getSettings()).accessoryMaterials.find((entry) => entry.id === washers.id);
    assert.equal((await part()).stockQuantity, 25);
    const partial = await db.getPurchasing();
    assert.equal(partial.orders[0].supplier.name, "Vendor");
    assert.equal(partial.orders[0].lines[0].price, 3.5);
    assert.equal((await part()).pricePerPack, 2);
    const plan = shoppingList([], new Map(), [await part()], [], [], { purchases: partial.orders });
    assert.deepEqual([plan.parts[0].ordered, plan.parts[0].available, plan.parts[0].packs], [75,25,1]);
    assert.equal(await buy(4, receive([76,0])), 409);
    assert.equal(await buy(4, receive([0,1000])), 200);
    assert.equal((await db.listAccessoryStockMovements()).length, before + 1);
    assert.equal(await buy(5, receive([75,0])), 200);
    assert.equal(await buy(6, receive([1,0])), 409);
    assert.equal((await part()).stockQuantity, 100);
    assert.equal((await db.listAccessoryStockMovements()).length, before + 2);
    assert.deepEqual((await db.getPurchasing()).orders[0].receipts.map((r) => r.quantities), [[25,0],[0,1000],[75,0]]);
    assert.equal(await buy(6, {...purchase, lines:[{...line, units:20}]}), 200);
    const second = (await db.getPurchasing()).orders[0].id;
    await db.updateSettings((current) => ({...current, accessoryMaterials:current.accessoryMaterials.filter((entry) => entry.id !== washers.id)}));
    assert.equal(await buy(7, {action:"receive", id:second, quantities:[40]}), 409);
    assert.equal((await db.getPurchasing()).orders[0].receipts.length, 0);
    assert.equal(await buy(7, {action:"cancel", id:second}), 200);
    assert.equal(incomingAccessories((await db.getPurchasing()).orders).get(washers.id), 0);
    const terms = { shipping: 5, minimum: 30, freeFrom: 50 };
    const delivery = {leadDays:3, bufferDays:0};
    assert.equal(await buy(8, {action:"supplier", name:"Second", contact:"", delivery:{...delivery,leadDays:-1}}), 400);
    assert.equal(await buy(8, {action:"supplier", name:"Second", contact:"", delivery,
      conditions:{currency:purchase.currency, terms}}), 200);
    const secondSupplier = (await db.getPurchasing()).suppliers[1].id;
    const drafts = [
      { supplierId, reference:"A", lines:[purchase.lines[1]] },
      { supplierId:secondSupplier, reference:"B", lines:[line] },
    ];
    const split = {action:"orders", currency:purchase.currency, drafts};
    assert.equal(await buy(9, split), 409);
    assert.equal((await db.getPurchasing()).orders.length, 2);
    drafts[1].lines = [{...purchase.lines[1], name:"PETG", quantity:750, price:21}];
    assert.equal(await buy(9, split), 200);
    assert.equal(await buy(9, split), 409);
    const savedOrders = (await db.getPurchasing()).orders;
    assert.equal(savedOrders.length, 4);
    assert.equal(await buy(10, {action:"supplier", id:secondSupplier, name:"Second", contact:"",
      conditions:{currency:purchase.currency, terms:{...terms,shipping:12}}}), 200);
    assert.deepEqual((await db.getPurchasing()).orders[1].supplier.terms[purchase.currency], terms);
    assert.deepEqual((await db.getPurchasing()).suppliers.find((row) => row.id === secondSupplier).delivery, delivery);
    assert.deepEqual(savedOrders.slice(0,2).map(({supplier, reference, lines}) =>
      ({ supplierId:supplier.id, reference, lines })), drafts);
    assert.equal((await db.listAccessoryStockMovements()).length, before + 2);
    console.log("Accessory catalog, batch creation and label persistence verified");
  `;
  try {
    const result = spawnSync(process.execPath, [
      "--import", pathToFileURL(requireModule.resolve("tsx")).href, "--input-type=module", "--eval", script,
    ], {
      cwd: directory,
      env: { ...process.env, AUTH_ENABLED: "false", DB_DRIVER: "sqlite", TSX_TSCONFIG_PATH: path.resolve("tsconfig.json") },
      encoding: "utf8", timeout: 60_000,
    });
    assert.equal(result.status, 0, `${result.error?.message ?? ""}\n${result.stdout}\n${result.stderr}`);
    assert.ok(result.stdout.includes("Accessory catalog, batch creation and label persistence verified"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
