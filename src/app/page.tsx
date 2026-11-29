import { getSettings, listPrints } from "@/lib/db";
import { requireSetupComplete } from "@/lib/setupGuard";
import { translate } from "@/lib/i18n";
import { UploadForm } from "@/components/UploadForm";
import { ManualPrintForm } from "@/components/ManualPrintForm";
import { PrintList } from "@/components/PrintList";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { hasPermission } from "@/lib/auth/permissions";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await requirePage("prints.read");
  const settings = await getSettings();
  requireSetupComplete(settings);
  const lang = settings.general.language;
  const prints = await listPrints();

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
          {translate(lang, "dashboard.title", undefined, settings.customLanguagePacks)}
        </h1>
        <p className="mt-1 text-slate-500 dark:text-slate-400">
          {translate(lang, "dashboard.subtitle", undefined, settings.customLanguagePacks)}
        </p>
      </div>

      {hasPermission(user, "prints.write", authEnabled()) && <>
        <UploadForm />
        <ManualPrintForm materials={settings.materials} />
      </>}

      <PrintList prints={prints} canEdit={hasPermission(user, "prints.write", authEnabled())} languagePacks={settings.customLanguagePacks} />
    </div>
  );
}
