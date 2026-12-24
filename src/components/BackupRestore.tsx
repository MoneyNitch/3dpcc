"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useLocale } from "@/lib/locale";
import type { AutomaticBackupEntry } from "@/lib/automaticBackup";

type AutomaticStatus = {
  configuration: "ready" | "missing" | "invalid";
  backups: AutomaticBackupEntry[];
  lastAttempt: string | null;
  lastError: string | null;
};
type RestoreTarget = { kind: "file"; file: File } | { kind: "automatic"; name: string };

export function BackupRestore() {
  const { t, lang } = useLocale();
  const [passphrase, setPassphrase] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<"export" | "restore" | "configure" | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const [restorePassword, setRestorePassword] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const restoreDialog = useRef<HTMLDialogElement>(null);
  const restoreTitleId = useId();
  const restoreDescriptionId = useId();
  const [automaticPassword, setAutomaticPassword] = useState("");
  const [automaticConfirmation, setAutomaticConfirmation] = useState("");
  const [configurationMessage, setConfigurationMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [automatic, setAutomatic] = useState<AutomaticStatus | null>(null);
  const [automaticLoadError, setAutomaticLoadError] = useState(false);
  const inputClass =
    "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100";

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch("/api/backup/automatic", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error(`Automatic backup status: ${response.status}`);
        setAutomatic(await response.json());
        setAutomaticLoadError(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Could not load automatic backups:", error);
        setAutomaticLoadError(true);
      } finally { loading = false; }
    }
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!restoreTarget || !restoreDialog.current) return;
    const dialog = restoreDialog.current;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    dialog.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [restoreTarget]);

  useEffect(() => {
    if (restoreTarget && restoreError && busy === null) {
      restoreDialog.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }, [restoreTarget, restoreError, busy]);

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    setFile(event.target.files?.[0] ?? null);
    setMessage(null);
  }

  async function exportBackup() {
    if (passphrase.length < 12) {
      setMessage({ type: "error", text: t("backup.passwordRequired") });
      return;
    }
    setBusy("export");
    setMessage(null);
    try {
      const response = await fetch("/api/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ passphrase }),
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error ?? t("backup.exportFailed"));
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `3dpcc-backup-${new Date().toISOString().slice(0, 10)}.3dpcc`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setMessage({ type: "success", text: t("backup.exported") });
    } catch (error) {
      console.error("Could not export backup:", error);
      setMessage({ type: "error", text: error instanceof Error ? error.message : t("backup.exportFailed") });
    } finally {
      setBusy(null);
    }
  }

  function openFileRestore() {
    if (!file) {
      setMessage({ type: "error", text: t("backup.fileRequired") });
      return;
    }
    openRestore({ kind: "file", file });
  }

  function openRestore(target: RestoreTarget) {
    setMessage(null);
    setRestoreError("");
    setRestorePassword("");
    setRestoreTarget(target);
  }

  function closeRestore() {
    if (busy === "restore") return;
    setRestoreTarget(null);
    setRestorePassword("");
    setRestoreError("");
  }

  async function restore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!restoreTarget) return;
    setBusy("restore");
    setRestoreError("");
    try {
      const response = restoreTarget.kind === "file"
        ? await fetch("/api/backup", {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-3DPCC-Backup-Password": encodeURIComponent(restorePassword),
            "X-3DPCC-Backup-Password-Encoding": "uri",
          },
          cache: "no-store", body: restoreTarget.file,
        })
        : await fetch("/api/backup/automatic", {
          method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
          body: JSON.stringify({ name: restoreTarget.name, passphrase: restorePassword }),
        });
      const body = await response.json();
      if (!response.ok) {
        if (restoreTarget.kind === "automatic") {
          const code = typeof body.error === "string" && ["busy", "password", "notFound"].includes(body.error) ? body.error : "failed";
          throw new Error(t(`backup.automaticError.${code}`));
        }
        throw new Error(typeof body.error === "string" ? body.error : t("backup.restoreFailed"));
      }
      setRestoreTarget(null);
      setRestorePassword("");
      setMessage({ type: "success", text: t("backup.restored") });
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      console.error("Could not restore backup:", error);
      setRestoreError(error instanceof Error ? error.message : t("backup.restoreFailed"));
    } finally {
      setBusy(null);
    }
  }

  async function configureAutomatic(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (automaticPassword !== automaticConfirmation) {
      setConfigurationMessage({ type: "error", text: t("backup.automaticPasswordMismatch") });
      return;
    }
    setBusy("configure");
    setConfigurationMessage(null);
    try {
      const response = await fetch("/api/backup/automatic/config", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ passphrase: automaticPassword, confirmation: automaticConfirmation }),
      });
      const body = await response.json();
      if (!response.ok) {
        const code = body.error === "busy" ? "busy" : "failed";
        throw new Error(t(`backup.automaticError.${code}`));
      }
      setAutomaticPassword("");
      setAutomaticConfirmation("");
      const status = await fetch("/api/backup/automatic", { cache: "no-store" });
      if (!status.ok) throw new Error(t("backup.automaticRefreshFailed"));
      setAutomatic(await status.json());
      setAutomaticLoadError(false);
      setConfigurationMessage({ type: "success", text: t("backup.automaticEnabled") });
    } catch (error) {
      console.error("Could not configure automatic backups:", error);
      setConfigurationMessage({ type: "error", text: error instanceof Error ? error.message : t("backup.automaticError.failed") });
    } finally { setBusy(null); }
  }

  return (
    <section className="mt-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-lg font-semibold text-slate-800 dark:text-slate-100">{t("backup.title")}</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t("backup.description")}</p>
      <div className="mt-5 border-b border-slate-200 pb-5 dark:border-slate-700">
        <h3 className="font-medium">{t("backup.automaticTitle")}</h3>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t("backup.automaticHelp")}</p>
        {automaticLoadError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{t("backup.automaticError.failed")}</p>}
        {!automatic && !automaticLoadError && <p className="mt-2 text-sm text-slate-500">{t("backup.automaticLoading")}</p>}
        {automatic && <>
          <p className={`mt-2 text-sm ${automatic.configuration === "ready" ? "text-slate-600 dark:text-slate-300" : "text-amber-700 dark:text-amber-400"}`}>
            {t(`backup.automaticStatus.${automatic.configuration}`)}
          </p>
          {configurationMessage && <p role={configurationMessage.type === "error" ? "alert" : "status"}
            className={`mt-2 text-sm ${configurationMessage.type === "error" ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
            {configurationMessage.text}
          </p>}
          {automatic.configuration !== "ready" && <form onSubmit={configureAutomatic} className="mt-4 flex max-w-md flex-col gap-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">{t("backup.automaticPasswordHint")}</p>
            <label className="block text-sm font-medium text-slate-600 dark:text-slate-300">
              {t("backup.automaticPassword")}
              <input className={inputClass} type="password" autoComplete="new-password" required minLength={12} maxLength={256}
                value={automaticPassword} onChange={(event) => setAutomaticPassword(event.target.value)} />
            </label>
            <label className="block text-sm font-medium text-slate-600 dark:text-slate-300">
              {t("backup.automaticPasswordConfirm")}
              <input className={inputClass} type="password" autoComplete="new-password" required minLength={12} maxLength={256}
                value={automaticConfirmation} onChange={(event) => setAutomaticConfirmation(event.target.value)} />
            </label>
            <button disabled={busy !== null} className="self-start rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600 disabled:opacity-50">
              {t(busy === "configure" ? "backup.automaticEnabling" : "backup.automaticEnable")}
            </button>
          </form>}
          {automatic.lastError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{t("backup.automaticLastFailed")}</p>}
          {automatic.backups.length === 0 ? <p className="mt-3 text-sm text-slate-500">{t("backup.automaticEmpty")}</p> :
            <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
              {automatic.backups.map((backup) => <li key={backup.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="text-sm">
                  <div className="font-medium">{backup.date}</div>
                  <div className="text-slate-500 dark:text-slate-400">
                    {new Intl.DateTimeFormat(lang === "de" ? "de-DE" : "en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(backup.createdAt))}
                    {" · "}{new Intl.NumberFormat(lang === "de" ? "de-DE" : "en-US", { maximumFractionDigits: 2 }).format(
                      backup.size >= 1024 * 1024 ? backup.size / (1024 * 1024) : backup.size / 1024
                    )} {backup.size >= 1024 * 1024 ? "MB" : "KB"}
                  </div>
                </div>
                <div className="flex gap-2 text-sm">
                  <a className="rounded-lg border border-slate-300 px-3 py-2 dark:border-slate-600" href={`/api/backup/automatic?name=${encodeURIComponent(backup.name)}`} download>{t("backup.automaticDownload")}</a>
                  <button type="button" disabled={busy !== null} onClick={() => openRestore({ kind: "automatic", name: backup.name })}
                    className="rounded-lg border border-red-300 px-3 py-2 text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-300">{t("backup.restore")}</button>
                </div>
              </li>)}
            </ul>}
        </>}
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t("backup.passwordHint")}</p>

      <label className="mt-4 block text-sm font-medium text-slate-600 dark:text-slate-300">
        {t("backup.exportPassword")}
        <input className={inputClass} type="password" autoComplete="new-password" minLength={12} maxLength={256}
          value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
      </label>

      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void exportBackup()} disabled={busy !== null}
          className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600 disabled:opacity-50">
          {busy === "export" ? t("backup.exporting") : t("backup.export")}
        </button>
      </div>

      <div className="mt-6 border-t border-slate-200 pt-5 dark:border-slate-700">
        <h3 className="font-medium">{t("backup.restoreTitle")}</h3>
        <label className="mt-3 block text-sm font-medium text-slate-600 dark:text-slate-300">
          {t("backup.file")}
          <input className={inputClass} type="file" accept=".3dpcc,application/octet-stream"
            onChange={chooseFile} />
        </label>
        <button type="button" onClick={openFileRestore} disabled={busy !== null}
          className="mt-3 rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950/30">
          {busy === "restore" ? t("backup.restoring") : t("backup.restore")}
        </button>
      </div>

      {message && (
        <p role={message.type === "error" ? "alert" : "status"} className={`mt-3 text-sm ${
          message.type === "error" ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"
        }`}>{message.text}</p>
      )}
      <dialog ref={restoreDialog} aria-labelledby={restoreTitleId} aria-describedby={restoreDescriptionId} aria-modal="true"
        onCancel={(event) => { event.preventDefault(); closeRestore(); }}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeRestore(); } }}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-950/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <h3 id={restoreTitleId} className="text-lg font-semibold">{t("backup.restoreTitle")}</h3>
          <button type="button" aria-label={t("auth.cancel")} disabled={busy === "restore"} onClick={closeRestore}
            className="shrink-0 rounded-lg px-3 py-1 text-xl text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-700">×</button>
        </div>
        {restoreTarget && <form onSubmit={restore} className="mt-4 flex flex-col gap-4">
          <p id={restoreDescriptionId} className="text-sm text-slate-600 dark:text-slate-300">{t("backup.confirmRestore")}</p>
          <p className="break-all text-sm text-slate-500 dark:text-slate-400">{restoreTarget.kind === "file" ? restoreTarget.file.name : restoreTarget.name}</p>
          <label className="block text-sm font-medium text-slate-600 dark:text-slate-300">
            {t("backup.password")}
            <input className={inputClass} type="password" autoComplete="off" required minLength={12} maxLength={256}
              disabled={busy === "restore"} value={restorePassword} onChange={(event) => setRestorePassword(event.target.value)} />
          </label>
          {restoreError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{restoreError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy === "restore"} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50">
              {t(busy === "restore" ? "backup.restoring" : "backup.restore")}
            </button>
            <button type="button" disabled={busy === "restore"} onClick={closeRestore}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-50 dark:border-slate-600">{t("auth.cancel")}</button>
          </div>
        </form>}
      </dialog>
    </section>
  );
}
