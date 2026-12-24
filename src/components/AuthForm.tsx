"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/lib/locale";
import type { Identity } from "@/lib/auth/permissions";
import { defaultPasswordPolicy, passwordPolicyError, type PasswordPolicy } from "@/lib/auth/passwordPolicy";
import { PasswordRequirements } from "./PasswordRequirements";
import { PasskeyLogin } from "./Passkeys";
import { OidcLogin, OidcReauth } from "./OidcControls";

/** Additional first-factor methods; every method continues through the shared 2FA step. */
export interface LoginMethods { passkey: boolean; oidc: boolean }

type Field = "username" | "oldPassword" | "password" | "confirmation";
const fieldForError: Record<string, Field> = {
  usernameUnchanged: "username", usernameTaken: "username", invalidLogin: "oldPassword",
  passwordUnchanged: "password", passwordTooShort: "password", passwordMismatch: "confirmation",
  passwordTooLong: "password", passwordReserved: "password", passwordUppercase: "password",
  passwordLowercase: "password", passwordNumber: "password", passwordSpecial: "password",
};

/**
 * Login form, credential change form, or – for passwordless SSO accounts (`passwordless`) – a form
 * to set a first password after a fresh "password-set" OIDC re-authentication (`resume`).
 */
export function AuthForm({ user, passwordPolicy = defaultPasswordPolicy, methods, passwordless = false, resume }: {
  user?: Identity; passwordPolicy?: PasswordPolicy; methods?: LoginMethods; passwordless?: boolean; resume?: string;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const errorField = fieldForError[error] as Field | undefined;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    // Read from the DOM so browser/password-manager autofill without input events is still submitted.
    const form = new FormData(event.currentTarget);
    const value = (name: Field) => String(form.get(name) ?? "");
    const username = value("username").trim();
    const password = value("password");
    if (user && passwordless) {
      const localError = passwordPolicyError(password, passwordPolicy) ?? (password !== value("confirmation") ? "passwordMismatch" : "");
      if (localError) { setError(localError); return; }
      await send({ action: "setPassword", password });
    } else if (user) {
      const oldPassword = value("oldPassword");
      const localError = user.mustChangeUsername && username.toLowerCase() === "admin" ? "usernameUnchanged"
        : passwordPolicyError(password, passwordPolicy) ?? (
          password === oldPassword ? "passwordUnchanged"
          : password !== value("confirmation") ? "passwordMismatch" : "");
      if (localError) { setError(localError); return; }
      await send({ action: "change", username, oldPassword, password });
    } else await send({ action: "login", username, password, rememberMe: form.get("rememberMe") === "on" });
  }
  async function send(payload: Record<string, string | boolean>) {
    setBusy(true);
    try {
      const response = await fetch("/api/auth", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) { setError(typeof body.error === "string" ? body.error : "serverError"); return; }
      router.replace(body.redirect);
      router.refresh();
    } catch (error) {
      console.error("Authentication request failed:", error);
      setError("serverError");
    } finally { setBusy(false); }
  }
  const inputClass = (field: Field) => `w-full rounded-lg border bg-white px-3 py-2 dark:bg-slate-950 ${errorField === field
    ? "border-red-500 dark:border-red-500" : "border-slate-300 dark:border-slate-700"}`;
  const passwordType = showPasswords ? "text" : "password";
  const invalid = (field: Field) => errorField === field || undefined;
  const cardClass = "mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900";
  if (user && passwordless && resume !== "password-set") return (
    <section className={cardClass}>
      <h1 className="text-2xl font-semibold">{t("auth.account")}</h1>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t("auth.setPasswordHelp")}</p>
      <OidcReauth purpose="password-set" label={t("auth.setPasswordReauth")} />
    </section>
  );
  const changing = user && !passwordless;
  return (
    <form ref={formRef} onSubmit={submit} className={cardClass}>
      <h1 className="text-2xl font-semibold">{t(user ? "auth.account" : "auth.login")}</h1>
      {user && <p className="text-sm text-slate-500 dark:text-slate-400">{t(passwordless ? "auth.setPasswordReady" : user.mustChangeUsername ? "auth.bootstrap" : user.mustChangePassword ? "auth.passwordRequired" : "auth.changeHelp")}</p>}
      {!passwordless && <label className="text-sm">{t(user?.mustChangeUsername ? "auth.newUsernameHint" : "auth.username")}
        <input id="auth-username" name="username" className={inputClass("username")} aria-invalid={invalid("username")}
          defaultValue={user && !user.mustChangeUsername ? user.username : ""} required minLength={3} maxLength={64}
          pattern="[a-zA-Z0-9_.\-]+" autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </label>}
      {changing && <label className="text-sm">{t("auth.oldPassword")}
        <input id="auth-old-password" name="oldPassword" className={inputClass("oldPassword")} aria-invalid={invalid("oldPassword")}
          type={passwordType} required maxLength={128} autoComplete="current-password" />
      </label>}
      <label className="text-sm">{t(user ? "auth.newPassword" : "auth.password")}
        <input id="auth-password" name="password" className={inputClass("password")} aria-invalid={invalid("password")}
          type={passwordType} required minLength={user ? passwordPolicy.minLength : 1} maxLength={128} autoComplete={user ? "new-password" : "current-password"} />
      </label>
      {!user && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="rememberMe" />
        {t("auth.rememberMe")}
      </label>}
      {user && <PasswordRequirements policy={passwordPolicy} />}
      {user && <label className="text-sm">{t("auth.confirmPassword")}
        <input id="auth-confirmation" name="confirmation" className={inputClass("confirmation")} aria-invalid={invalid("confirmation")}
          type={passwordType} required minLength={passwordPolicy.minLength} maxLength={128} autoComplete="new-password" />
      </label>}
      {user && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={showPasswords} onChange={(event) => setShowPasswords(event.target.checked)} />
        {t("auth.showPasswords")}
      </label>}
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t(`auth.error.${error}`)}</p>}
      <button disabled={busy} className="rounded-lg bg-orange-600 px-4 py-2 text-white disabled:opacity-50">{t(busy ? "auth.working" : passwordless ? "auth.setPassword" : user ? "auth.saveCredentials" : "auth.login")}</button>
      {!user && (methods?.passkey || methods?.oidc) && <>
        <p className="flex items-center gap-3 text-xs text-slate-500 before:h-px before:flex-1 before:bg-slate-200 after:h-px after:flex-1 after:bg-slate-200 dark:text-slate-400 dark:before:bg-slate-700 dark:after:bg-slate-700">{t("auth.or")}</p>
        {methods.passkey && <div className="[&_button]:w-full [&_button]:rounded-lg [&_button]:border-slate-300 dark:[&_button]:border-slate-700">
          <PasskeyLogin labels={{ login: t("auth.passkey.login"), unsupported: t("auth.passkey.unsupported"), error: t("auth.passkey.error") }}
            onVerified={() => send({ action: "passkeyLogin", rememberMe: new FormData(formRef.current ?? undefined).get("rememberMe") === "on" })} />
        </div>}
        {methods.oidc && <OidcLogin label={t("auth.oidc.login")} />}
      </>}
    </form>
  );
}
