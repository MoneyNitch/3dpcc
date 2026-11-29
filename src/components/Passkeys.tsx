"use client";

import { useCallback, useEffect, useState } from "react";
import {
  browserSupportsWebAuthn, startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { useLocale } from "@/lib/locale";

interface PasskeyView { id: string; name: string; createdAt: number }
type Labels = {
  login: string; title: string; name: string; password: string; register: string;
  remove: string; empty: string; unsupported: string; error: string;
  reauthHelp?: string; reauthRegister?: string; reauthDelete?: string;
};

function OidcReauthButton({ purpose, label }: { purpose: "passkey-register" | "passkey-delete"; label: string }) {
  return <form action="/api/auth/oidc/reauth" method="post">
    <input type="hidden" name="purpose" value={purpose} />
    <button type="submit" className="rounded border px-3 py-2">{label}</button>
  </form>;
}

async function post(body: object) {
  const response = await fetch("/api/auth/passkeys", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("Passkey request failed");
  return response.json();
}

// onVerified must call the common MFA endpoint; verification alone does not log in.
export function PasskeyLogin({ labels, onVerified }: { labels: Pick<Labels, "login" | "unsupported" | "error">; onVerified: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function login() {
    setError("");
    if (!browserSupportsWebAuthn()) { setError(labels.unsupported); return; }
    setBusy(true);
    try {
      const { options }: { options: PublicKeyCredentialRequestOptionsJSON } = await post({ action: "loginOptions" });
      const response = await startAuthentication({ optionsJSON: options });
      await post({ action: "loginVerify", response });
      await onVerified();
    } catch { setError(labels.error); } finally { setBusy(false); }
  }
  return <div>
    <button type="button" disabled={busy} onClick={login} className="rounded border px-3 py-2 disabled:opacity-50">{labels.login}</button>
    {error && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
  </div>;
}

export function PasskeyManagement({ labels }: { labels: Labels }) {
  const { t } = useLocale();
  const [keys, setKeys] = useState<PasskeyView[]>([]);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const response = await fetch("/api/auth/passkeys", { cache: "no-store" });
    if (!response.ok) throw new Error("Passkey request failed");
    const data: { passkeys: PasskeyView[]; hasPassword: boolean } = await response.json();
    setKeys(data.passkeys);
    setHasPassword(data.hasPassword);
  }, []);
  useEffect(() => {
    let active = true;
    fetch("/api/auth/passkeys", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Passkey request failed");
        return response.json() as Promise<{ passkeys: PasskeyView[]; hasPassword: boolean }>;
      })
      .then((data) => { if (active) { setKeys(data.passkeys); setHasPassword(data.hasPassword); } })
      .catch(() => { if (active) setError(labels.error); });
    return () => { active = false; };
  }, [labels.error]);
  async function perform(action: "register" | "remove", id?: string) {
    setError("");
    if (action === "register" && !browserSupportsWebAuthn()) { setError(labels.unsupported); return; }
    setBusy(true);
    try {
      if (action === "register") {
        const { options }: { options: PublicKeyCredentialCreationOptionsJSON } = await post({ action: "registerOptions", password });
        const response = await startRegistration({ optionsJSON: options });
        await post({ action: "registerVerify", response, name });
        setName("");
      } else {
        await post({ action: "remove", password, id });
      }
      setPassword("");
      await refresh();
    } catch { setPassword(""); setError(labels.error); } finally { setBusy(false); }
  }
  const canAttemptChange = hasPassword === false || (hasPassword === true && !!password);
  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">{labels.title}</h2>
    {hasPassword === false && <p className="text-sm">{labels.reauthHelp}</p>}
    {keys.length === 0 ? <p>{labels.empty}</p> : <ul className="space-y-2">
      {keys.map((key) => <li key={key.id} className="flex items-center justify-between gap-3">
        <span>{key.name}</span>
        <div className="flex flex-wrap gap-2">
          {hasPassword === false && <OidcReauthButton purpose="passkey-delete" label={labels.reauthDelete ?? t("auth.oidc.login")} />}
          <button type="button" disabled={busy || !canAttemptChange} onClick={() => perform("remove", key.id)} className="rounded border px-3 py-2 disabled:opacity-50">{labels.remove}</button>
        </div>
      </li>)}
    </ul>}
    {hasPassword && <label className="block">{labels.password}
      <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="block w-full rounded border px-3 py-2" />
    </label>}
    <label className="block">{labels.name}
      <input type="text" maxLength={64} value={name} onChange={(event) => setName(event.target.value)} className="block w-full rounded border px-3 py-2" />
    </label>
    {hasPassword === false && <OidcReauthButton purpose="passkey-register" label={labels.reauthRegister ?? t("auth.oidc.login")} />}
    <button type="button" disabled={busy || !canAttemptChange || !name.trim()} onClick={() => perform("register")} className="rounded border px-3 py-2 disabled:opacity-50">{labels.register}</button>
    {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
  </section>;
}
