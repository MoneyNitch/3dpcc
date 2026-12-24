import { z } from "zod";
import { authEnabled, authorize, requestIdentity } from "@/lib/auth/server";
import { hasPermission } from "@/lib/auth/permissions";
import { getPurchasing, getSettings, listAccessoryStockMovements, listMaterialBookings, listOrders, listPrints } from "@/lib/db";
import { purchaseDeadlines } from "@/lib/purchaseDeadlines";
import { shoppingList, type ShoppingPrint } from "@/lib/shoppingList";
import { shoppingPrints } from "@/lib/shoppingPrints";
import { loadSpoolResults } from "@/lib/filamentConfig";
import type { ExternalSpoolResult } from "@/lib/externalFilaments";
import { inventoryStatistics, usageStart } from "@/lib/inventoryStatistics";
import { activeNotices } from "@/lib/notifications";
import { localDateKey } from "@/lib/orderFilters";
import { calendarJobs } from "@/lib/orderPlanning";

export async function GET(request: Request) {
  const denied = await authorize(request, ["settings.read", "documents.read"]);
  if (denied) return denied;
  const enabled = authEnabled();
  const user = enabled ? await requestIdentity(request, true) : null;
  const settings = await getSettings();
  const access = {
    orders: settings.features.orders && hasPermission(user, "documents.read", enabled),
    settings: hasPermission(user, "settings.read", enabled),
  };
  const now = new Date();
  const today = localDateKey(now);
  const params = new URL(request.url).searchParams;
  const day = z.iso.date().safeParse(params.get("today") ?? today);
  if (!day.success) return Response.json({ error: "notifications.failed" }, { status: 400 });
  let dayKey = localDateKey;
  const timeZone = params.get("timeZone");
  if (timeZone) {
    try {
      dayKey = new Intl.DateTimeFormat("sv-SE", { timeZone }).format;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return Response.json({ error: "notifications.failed" }, { status: 400 });
    }
  }
  const needsHours = access.settings && settings.maintenance.some((row) => row.tasks.some((task) => task.hours !== null));
  const canSeeSpools = access.settings && hasPermission(user, "prints.read", enabled) && hasPermission(user, "documents.read", enabled);
  const [orders, prints, movements, bookings, purchasing] = await Promise.all([
    access.orders || needsHours ? listOrders() : [],
    needsHours ? listPrints() : [],
    access.settings && settings.accessoryMaterials.length ? listAccessoryStockMovements() : [],
    canSeeSpools ? listMaterialBookings() : [],
    canSeeSpools && access.orders ? getPurchasing() : null,
  ]);
  const assigned = access.orders ? orders.filter((order) => order.printerId) : [];
  const reservedPrints = purchasing || assigned.length
    ? await shoppingPrints(purchasing ? orders : assigned, settings) : new Map<string, ShoppingPrint>();
  const schedule = { jobs: calendarJobs(assigned, reservedPrints), now: now.getTime(), dayKey };
  const start = usageStart(now, 90);
  const providers = new Set(bookings.filter((booking) => booking.status === "confirmed" && booking.kind === "consumption"
    && Date.parse(booking.createdAt) >= start && Date.parse(booking.createdAt) <= now.getTime()).map((booking) => booking.provider));
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  let results: ExternalSpoolResult[] = [];
  const reservedSpools = purchasing && [...reservedPrints.values()].some(({ inputs }) => Object.keys(inputs.externalSpools ?? {}).length);
  if (providers.size || reservedSpools) {
    try {
      results = await loadSpoolResults(purchasing ? undefined : [...providers]);
      if (results.some((result) => result.error)) headers.set("X-Spool-Alerts", "incomplete");
    } catch (error) {
      console.error("Could not load spool alerts", error);
      headers.set("X-Spool-Alerts", "incomplete");
    }
  }
  const spools = results.flatMap((result) => result.spools);
  const inventory = access.settings ? inventoryStatistics(settings.accessoryMaterials, spools, movements, bookings, now) : undefined;
  const deadlines = purchasing ? purchaseDeadlines(shoppingList(orders, reservedPrints, settings.accessoryMaterials,
    movements, spools, { bookings, purchases: purchasing.orders, now }), purchasing, settings.general.currency, today) : [];
  return Response.json(activeNotices(settings, orders, prints, access, day.data, today, inventory, deadlines, schedule), { headers });
}
