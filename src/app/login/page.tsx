import { redirect } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { authEnabled, currentIdentity } from "@/lib/auth/server";

export const dynamic = "force-dynamic";
export default async function LoginPage() {
  if (!authEnabled()) redirect("/");
  const user = await currentIdentity();
  if (user) redirect(user.mustChangePassword || user.mustChangeUsername ? "/account" : "/");
  return <div className="flex min-h-[calc(100svh-8rem)] items-center justify-center py-8"><AuthForm /></div>;
}
