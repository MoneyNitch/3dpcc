import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { MfaChallengeForm } from "@/components/MfaChallengeForm";
import { authEnabled, currentIdentity } from "@/lib/auth/server";
import { mfaCookieName } from "@/lib/auth/mfaHttp";
import { getAuthStore } from "@/lib/auth/store";

export const dynamic = "force-dynamic";
export default async function MfaChallengePage() {
  if (!authEnabled()) redirect("/");
  if (await currentIdentity()) redirect("/");
  const store = getAuthStore();
  await store.initialize();
  if (!store.mfaPending((await cookies()).get(mfaCookieName)?.value ?? "")) redirect("/login");
  return <div className="flex min-h-[calc(100svh-8rem)] items-center justify-center py-8"><MfaChallengeForm /></div>;
}
