import { redirect } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { authEnabled, requirePage } from "@/lib/auth/server";
import { getAuthStore } from "@/lib/auth/store";

export const dynamic = "force-dynamic";
export default async function AccountPage() {
  if (!authEnabled()) redirect("/");
  const user = await requirePage(undefined, true);
  return user && <div className="flex min-h-[calc(100svh-8rem)] items-center justify-center py-8">
    <AuthForm user={user} passwordPolicy={getAuthStore().passwordPolicy()} />
  </div>;
}
