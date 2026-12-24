import assert from "node:assert/strict";
import { test } from "node:test";
import { getNavigation, isNavigationActive } from "./navigation";
import { parseLayoutMode } from "./layoutMode";
import { defaultSettings } from "./db/shared";
import type { Identity } from "./auth/permissions";

const user: Identity = {
  id: "reader", username: "reader", roleId: "reader", active: true,
  mustChangePassword: false, mustChangeUsername: false, permissions: ["prints.read"],
};

test("navigation respects feature switches and permissions in both layouts", () => {
  const features = { ...defaultSettings.features, products: false };
  assert.deepEqual(getNavigation(features, true, user, true).map((link) => link.href), ["/"]);
  const full = getNavigation(features, false, null, true).map((link) => link.href);
  assert.ok(full.includes("/orders") && full.includes("/settings") && full.includes("/api/v1/docs"));
  assert.ok(full.includes("/maintenance"));
  assert.ok(full.includes("/shopping"));
  assert.ok(full.includes("/calendar"));
  assert.ok(!getNavigation({ ...features, orders: false }, false, null, true).some((link) => link.href === "/calendar"));
  assert.ok(!getNavigation({ ...features, orders: false }, false, null, true).some((link) => link.href === "/shopping"));
  assert.ok(!getNavigation(features, true, { ...user, permissions: ["documents.read", "settings.read"] }, true)
    .some((link) => link.href === "/shopping"));
  assert.ok(!full.includes("/products"));
  assert.deepEqual(getNavigation(features, true, { ...user, mustChangePassword: true }, true), []);
  assert.ok(!getNavigation(features, false, null, false).some((link) => link.href === "/api/v1/docs"));
});

test("sidebar selects print details without selecting unrelated paths", () => {
  assert.equal(isNavigationActive("/prints/123", "/"), true);
  assert.equal(isNavigationActive("/orders/123", "/orders"), true);
  assert.equal(isNavigationActive("/orders-extra", "/orders"), false);
  assert.equal(isNavigationActive("/orders", "/"), false);
});

test("layout cookie defaults to sidebar and keeps the classic choice", () => {
  assert.equal(parseLayoutMode(undefined), "sidebar");
  assert.equal(parseLayoutMode("unexpected"), "sidebar");
  assert.equal(parseLayoutMode("sidebar"), "sidebar");
  assert.equal(parseLayoutMode("classic"), "classic");
});
