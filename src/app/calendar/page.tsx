import { ProductionCalendar } from "@/components/ProductionCalendar";
import { hasPermission } from "@/lib/auth/permissions";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { getSettings, listOrders } from "@/lib/db";
import { calendarJobs } from "@/lib/orderPlanning";
import { shoppingPrints } from "@/lib/shoppingPrints";
import { requireFeatureEnabled, requireSetupComplete } from "@/lib/setupGuard";

export const dynamic = "force-dynamic";

export default async function CalendarPage() {
  const user = await requirePage("documents.read");
  const settings = await getSettings();
  requireSetupComplete(settings);
  requireFeatureEnabled(settings, "orders");
  const orders = await listOrders();
  const jobs = calendarJobs(orders, await shoppingPrints(orders, settings));
  return <ProductionCalendar jobs={jobs} printers={settings.printers.map(({ id, name }) => {
    const state = settings.maintenance.find((item) => item.printerId === id);
    return { id, name, revision: state?.revision ?? 0, downtimes: state?.downtimes ?? [] };
  })}
    canManageDowntime={hasPermission(user, "settings.write", authEnabled())}
    canEdit={hasPermission(user, "documents.write", authEnabled())} />;
}
