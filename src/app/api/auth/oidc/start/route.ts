import { beginOidc } from "@/lib/auth/oidc-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return beginOidc(request, "login"); }
