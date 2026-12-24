"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";
import type { MfaStatus } from "@/lib/auth/store";

type Step = "idle" | "reauth" | "scan" | "codes";
type EnabledAction = "disable" | "regenerate" | null;
interface Setup { secret: string; uri: string; qr: string }

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950";
const primaryClass = "rounded-lg bg-orange-600 px-4 py-2 text-white disabled:opacity-50";
const secondaryClass = "rounded-lg border border-slate-300 px-4 py-2 disabled:opacity-50 dark:border-slate-700";

class MfaRequestError extends Error {}

async function post(payload: object) {
  const response = await fetch("/api/auth/mfa", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) throw new MfaRequestError(typeof body.error === "string" ? body.error : "serverError");
  return body;
}

/** Self-service TOTP enrollment, recovery codes and deactivation for the signed-in account. */
export function MfaSettings({ initial, resume }: { initial: MfaStatus; resume?: string }) {
  const { t } = useLocale();
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  // `resume` is the OIDC re-authentication purpose after returning to /account?oidcReauth=...
  const [step, setStep] = useState<Step>(!initial.enabled && resume === "mfa-enroll" ? "reauth" : "idle");
  const [action, setAction] = useState<EnabledAction>(!initial.enabled ? null
    : resume === "mfa-disable" ? "disable" : resume === "mfa-recovery" ? "regenerate" : null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [codesNew, setCodesNew] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true); setError(""); setMessage("");
    try { await work(); }
    catch (error) {
      if (error instanceof MfaRequestError) setError(error.message);
      else { console.error("Two-factor request failed:", error); setError("serverError"); }
    }
    finally { setBusy(false); }
  }
  function field(event: React.FormEvent<HTMLFormElement>, name: string): string | undefined {
    const value = new FormData(event.currentTarget).get(name);
    return typeof value === "string" && value !== "" ? value : undefined;
  }
  function startSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = field(event, "password");
    void run(async () => {
      setSetup(await post({ action: "setup", ...(password ? { password } : {}) }));
      setStep("scan");
    });
  }
  function confirmSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = field(event, "code") ?? "";
    void run(async () => {
      const body = await post({ action: "confirm", code });
      setCodes(body.recoveryCodes); setCodesNew(false); setSetup(null); setStep("codes");
      setStatus({ ...status, enabled: true, setupPending: false, recoveryCodesRemaining: body.recoveryCodes.length });
    });
  }
  function submitEnabled(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = field(event, "password");
    const code = field(event, "code") ?? "";
    const current = action;
    void run(async () => {
      const body = await post({ action: current, code, ...(password ? { password } : {}) });
      setAction(null);
      if (current === "disable") {
        setStatus({ ...status, enabled: false, recoveryCodesRemaining: 0 });
        setMessage(t("auth.mfa.disabledDone"));
      } else {
        setCodes(body.recoveryCodes); setCodesNew(true); setStep("codes");
        setStatus({ ...status, recoveryCodesRemaining: body.recoveryCodes.length });
      }
    });
  }
  function download() {
    const url = URL.createObjectURL(new Blob([`3D-PCC ${t("auth.mfa.recoveryTitle")}\n\n${codes.join("\n")}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url; link.download = "3d-pcc-recovery-codes.txt"; link.click();
    URL.revokeObjectURL(url);
  }
  function finishCodes() {
    setCodes([]); setStep("idle");
    router.refresh();
  }
  const passwordField = status.hasPassword
    ? <label className="text-sm">{t("auth.mfa.currentPassword")}
      <input name="password" type="password" required maxLength={128} autoComplete="current-password" className={inputClass} />
    </label>
    : <p className="text-sm text-slate-500 dark:text-slate-400">{t("auth.mfa.oidcReauthHelp")}</p>;
  // Passwordless accounts obtain a single-use OIDC proof first; it is consumed by the next MFA request.
  const purpose = status.enabled ? (action === "disable" ? "mfa-disable" : "mfa-recovery") : "mfa-enroll";
  const oidcReauth = !status.hasPassword && <form action="/api/auth/oidc/reauth" method="post">
    <input type="hidden" name="purpose" value={purpose} />
    <button type="submit" className={secondaryClass}>{t("auth.mfa.oidcReauth")}</button>
  </form>;

  return (
    <section aria-labelledby="mfa-title" className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3">
        <h2 id="mfa-title" className="text-lg font-semibold">{t("auth.mfa.title")}</h2>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${status.enabled
          ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300"
          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"}`}>{t(status.enabled ? "auth.mfa.statusEnabled" : "auth.mfa.statusDisabled")}</span>
      </div>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t("auth.mfa.help")}</p>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t(`auth.error.${error}`)}</p>}
      {message && <p role="status" className="text-sm text-green-700 dark:text-green-400">{message}</p>}

      {step === "codes" && <div className="flex flex-col gap-3">
        <h3 className="font-medium">{t("auth.mfa.recoveryTitle")}</h3>
        <p className="text-sm text-slate-600 dark:text-slate-300">{t(codesNew ? "auth.mfa.recoveryNew" : "auth.mfa.recoveryHelp")}</p>
        <ul className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 font-mono text-sm dark:bg-slate-950">
          {codes.map((code) => <li key={code}>{code}</li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryClass} onClick={download}>{t("auth.mfa.download")}</button>
          <button type="button" className={primaryClass} onClick={finishCodes}>{t("auth.mfa.done")}</button>
        </div>
      </div>}

      {step !== "codes" && !status.enabled && <>
        {step === "idle" && <button type="button" className={primaryClass} onClick={() => { setError(""); setMessage(""); setStep("reauth"); }}>{t("auth.mfa.setup")}</button>}
        {step === "reauth" && oidcReauth}
        {step === "reauth" && <form onSubmit={startSetup} className="flex flex-col gap-3">
          {passwordField}
          <div className="flex gap-2">
            <button disabled={busy} className={primaryClass}>{t(busy ? "auth.working" : "auth.mfa.continue")}</button>
            <button type="button" className={secondaryClass} onClick={() => setStep("idle")}>{t("auth.mfa.cancel")}</button>
          </div>
        </form>}
        {step === "scan" && setup && <form onSubmit={confirmSetup} className="flex flex-col gap-3">
          <p className="text-sm text-slate-600 dark:text-slate-300">{t("auth.mfa.scan")}</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- server-generated data URL */}
          <img src={setup.qr} alt={t("auth.mfa.qrAlt")} width={220} height={220} className="mx-auto rounded bg-white p-2" />
          <label className="text-sm">{t("auth.mfa.manualKey")}
            <input readOnly value={setup.secret} className={`${inputClass} font-mono text-xs`} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <label className="text-sm">{t("auth.mfa.code")}
            <input name="code" required minLength={6} maxLength={7} inputMode="numeric" pattern="[0-9 ]{6,7}" autoComplete="one-time-code" className={`${inputClass} font-mono tracking-widest`} />
          </label>
          <div className="flex gap-2">
            <button disabled={busy} className={primaryClass}>{t(busy ? "auth.working" : "auth.mfa.activate")}</button>
            <button type="button" className={secondaryClass} onClick={() => { setSetup(null); setStep("idle"); }}>{t("auth.mfa.cancel")}</button>
          </div>
        </form>}
      </>}

      {step !== "codes" && status.enabled && <>
        <p className="text-sm">{t("auth.mfa.recoveryRemaining", { count: status.recoveryCodesRemaining })}</p>
        {status.recoveryCodesRemaining <= 3 && <p className="text-sm text-amber-700 dark:text-amber-400">{t("auth.mfa.recoveryLow")}</p>}
        {!action && <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryClass} onClick={() => { setError(""); setMessage(""); setAction("regenerate"); }}>{t("auth.mfa.regenerate")}</button>
          <button type="button" className={`${secondaryClass} text-red-600 dark:text-red-400`} onClick={() => { setError(""); setMessage(""); setAction("disable"); }}>{t("auth.mfa.disable")}</button>
        </div>}
        {action && oidcReauth}
        {action && <form onSubmit={submitEnabled} className="flex flex-col gap-3">
          <h3 className="font-medium">{t(action === "disable" ? "auth.mfa.disable" : "auth.mfa.regenerate")}</h3>
          {passwordField}
          <label className="text-sm">{t("auth.mfa.codeOrRecovery")}
            <input name="code" required minLength={6} maxLength={20} autoComplete="one-time-code" spellCheck={false} className={`${inputClass} font-mono tracking-widest`} />
          </label>
          <div className="flex gap-2">
            <button disabled={busy} className={action === "disable" ? "rounded-lg bg-red-600 px-4 py-2 text-white disabled:opacity-50" : primaryClass}>
              {t(busy ? "auth.working" : action === "disable" ? "auth.mfa.disable" : "auth.mfa.regenerate")}
            </button>
            <button type="button" className={secondaryClass} onClick={() => setAction(null)}>{t("auth.mfa.cancel")}</button>
          </div>
        </form>}
      </>}
    </section>
  );
}
