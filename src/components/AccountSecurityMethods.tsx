"use client";

import { useLocale } from "@/lib/locale";
import { OidcLink } from "./OidcControls";
import { PasskeyManagement } from "./Passkeys";

export function AccountSecurityMethods({ passkeys, oidc }: { passkeys: boolean; oidc: boolean }) {
  const { t } = useLocale();
  if (!passkeys && !oidc) return null;

  const card = "rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900";
  return <div className="w-full max-w-md space-y-4">
    {passkeys && <div className={card}>
      <PasskeyManagement labels={{
        login: t("auth.passkey.login"),
        title: t("auth.passkey.title"),
        name: t("auth.passkey.name"),
        password: t("auth.passkey.password"),
        register: t("auth.passkey.register"),
        remove: t("auth.passkey.remove"),
        empty: t("auth.passkey.empty"),
        unsupported: t("auth.passkey.unsupported"),
        error: t("auth.passkey.error"),
        reauthHelp: t("auth.passkey.reauthHelp"),
        reauthRegister: t("auth.passkey.reauthRegister"),
        reauthDelete: t("auth.passkey.reauthDelete"),
      }} />
    </div>}
    {oidc && <div className={card}>
      <h2 className="mb-3 text-lg font-semibold">{t("auth.oidc.title")}</h2>
      <OidcLink label={t("auth.oidc.link")} passwordLabel={t("auth.oldPassword")} help={t("auth.oidc.help")} />
    </div>}
  </div>;
}
