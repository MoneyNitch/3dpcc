"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";

async function post(payload: object) {
  const response = await fetch("/api/auth", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  return { ok: response.ok, body };
}

export function MfaChallengeForm() {
  const { t } = useLocale();
  const router = useRouter();
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
      const { ok, body } = await post({ action: "mfaVerify", code });
      if (!ok) {
        const code = typeof body.error === "string" ? body.error : "serverError";
        if (code === "mfaExpired") { router.replace("/login"); router.refresh(); return; }
        setError(code);
        return;
      }
      router.replace(body.redirect);
      router.refresh();
    } catch (error) {
      console.error("Second-factor request failed:", error);
      setError("serverError");
    } finally { setBusy(false); }
  }
  async function cancel() {
    setBusy(true);
    setError("");
    try {
      const { ok, body } = await post({ action: "mfaCancel" });
      if (!ok) {
        setError(typeof body.error === "string" ? body.error : "serverError");
        return;
      }
      router.replace("/login");
      router.refresh();
    } catch (error) {
      console.error("Could not cancel second-factor sign-in:", error);
      setError("serverError");
    } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <h1 className="text-2xl font-semibold">{t("auth.mfa.challengeTitle")}</h1>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t(recovery ? "auth.mfa.recoveryChallengeHelp" : "auth.mfa.challengeHelp")}</p>
      <label className="text-sm">{t(recovery ? "auth.mfa.recoveryCode" : "auth.mfa.code")}
        <input key={recovery ? "recovery" : "totp"} id="mfa-code" name="code" required autoFocus
          aria-invalid={Boolean(error) || undefined}
          className={`w-full rounded-lg border bg-white px-3 py-2 font-mono tracking-widest dark:bg-slate-950 ${error ? "border-red-500 dark:border-red-500" : "border-slate-300 dark:border-slate-700"}`}
          {...(recovery
            ? { minLength: 12, maxLength: 20, autoComplete: "off", autoCapitalize: "characters", spellCheck: false, placeholder: "XXXX-XXXX-XXXX" }
            : { minLength: 6, maxLength: 7, inputMode: "numeric" as const, pattern: "[0-9 ]{6,7}", autoComplete: "one-time-code", placeholder: "123456" })} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t(`auth.error.${error}`)}</p>}
      <button disabled={busy} className="rounded-lg bg-orange-600 px-4 py-2 text-white disabled:opacity-50">{t(busy ? "auth.working" : "auth.mfa.verify")}</button>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <button type="button" className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400" onClick={() => { setRecovery(!recovery); setError(""); }}>
          {t(recovery ? "auth.mfa.useTotp" : "auth.mfa.useRecovery")}
        </button>
        <button type="button" disabled={busy} className="text-slate-500 underline-offset-2 hover:underline disabled:opacity-50 dark:text-slate-400" onClick={cancel}>{t("auth.mfa.backToLogin")}</button>
      </div>
    </form>
  );
}
