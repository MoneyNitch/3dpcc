"use client";

import type { OidcReauthPurpose } from "@/lib/auth/oidc-store";

export function OidcLogin({ label }: { label: string }) {
  return <a href="/api/auth/oidc/start" className="block rounded-lg border border-slate-300 px-4 py-2 text-center dark:border-slate-700">{label}</a>;
}

export function OidcLink({ label, passwordLabel, help }: { label: string; passwordLabel: string; help: string }) {
  return <form action="/api/auth/oidc/link" method="post" className="flex flex-col gap-3">
    <p className="text-sm text-slate-500 dark:text-slate-400">{help}</p>
    <label className="text-sm">{passwordLabel}
      <input type="password" name="password" required maxLength={128} autoComplete="current-password"
        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" />
    </label>
    <button type="submit" className="rounded-lg border border-slate-300 px-4 py-2 dark:border-slate-700">{label}</button>
  </form>;
}

export function OidcReauth({ purpose, label }: { purpose: OidcReauthPurpose; label: string }) {
  return <form action="/api/auth/oidc/reauth" method="post">
    <input type="hidden" name="purpose" value={purpose} />
    <button type="submit" className="rounded-lg border border-slate-300 px-4 py-2 dark:border-slate-700">{label}</button>
  </form>;
}
