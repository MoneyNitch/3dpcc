import { redirect } from "next/navigation";
import { AuthForm, type LoginMethods } from "@/components/AuthForm";
import { authEnabled, currentIdentity } from "@/lib/auth/server";
import { passkeyConfig } from "@/lib/auth/passkeys";
import { oidcSettings } from "@/lib/auth/oidc-config";

export const dynamic = "force-dynamic";

function enabled(check: () => unknown, name: string): boolean {
  try { return Boolean(check()); }
  catch (error) { console.error(`3D-PCC ${name} sign-in is misconfigured and hidden:`, error); return false; }
}

export default async function LoginPage() {
  if (!authEnabled()) redirect("/");
  const user = await currentIdentity();
  if (user) redirect(user.mustChangePassword || user.mustChangeUsername ? "/account" : "/");
  const methods: LoginMethods = {
    passkey: Boolean(process.env.PASSKEY_ORIGIN) && enabled(passkeyConfig, "passkey"),
    oidc: enabled(oidcSettings, "OIDC"),
  };
  return <div className="flex min-h-[calc(100svh-8rem)] items-center justify-center py-8"><AuthForm methods={methods} /></div>;
}
