import { redirect } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { AccountSecurityMethods } from "@/components/AccountSecurityMethods";
import { MfaSettings } from "@/components/MfaSettings";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { getAuthStore } from "@/lib/auth/store";

export const dynamic = "force-dynamic";
export default async function AccountPage({ searchParams }: { searchParams: Promise<{ oidcReauth?: string | string[] }> }) {
  if (!authEnabled()) redirect("/");
  const user = await requirePage(undefined, true);
  const changeRequired = user && (user.mustChangePassword || user.mustChangeUsername);
  const resume = [(await searchParams).oidcReauth].flat()[0];
  const hasPassword = user ? getAuthStore().hasPassword(user.id) : false;
  return user && <div className="flex min-h-[calc(100svh-8rem)] flex-col items-center justify-center gap-6 py-8">
    <AuthForm user={user} passwordPolicy={getAuthStore().passwordPolicy()} passwordless={!hasPassword} resume={resume} />
    {!changeRequired && <MfaSettings initial={getAuthStore().mfaStatus(user.id)} resume={resume} />}
    {!changeRequired && <AccountSecurityMethods passkeys={Boolean(process.env.PASSKEY_ORIGIN)} oidc={process.env.OIDC_ENABLED === "true" && hasPassword} />}
  </div>;
}
