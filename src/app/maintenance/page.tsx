import { MaintenanceCard } from "@/components/MaintenanceCard";
import { hasPermission } from "@/lib/auth/permissions";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { getSettings, listOrders, listPrints } from "@/lib/db";
import { translate } from "@/lib/i18n";
import { emptyMaintenance, operatingHours } from "@/lib/maintenance";
import { localDateKey } from "@/lib/orderFilters";
import { requireSetupComplete } from "@/lib/setupGuard";

export const dynamic = "force-dynamic";

export default async function MaintenancePage() {
  const user = await requirePage("settings.read");
  const settings = await getSettings();
  requireSetupComplete(settings);
  const [orders, prints] = await Promise.all([listOrders(), listPrints()]);
  const meters = operatingHours(orders, prints);
  const today = localDateKey(new Date());
  const t = (key: string) => translate(settings.general.language, key, undefined, settings.customLanguagePacks);
  return <div className="flex flex-col gap-6">
    <div>
      <h1 className="text-2xl font-semibold">{t("nav.maintenance")}</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("maintenance.help")}</p>
    </div>
    {settings.printers.map(({ id, name }) => <MaintenanceCard key={id} name={name}
      initialState={settings.maintenance.find((item) => item.printerId === id) ?? emptyMaintenance(id)}
      initialMeter={meters.get(id) ?? { seconds: 0, missing: 0 }} initialToday={today}
      canEdit={hasPermission(user, "settings.write", authEnabled())} />)}
  </div>;
}
