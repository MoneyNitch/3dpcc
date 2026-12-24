"use client";

import { useState } from "react";
import { getIntlLocale } from "@/lib/i18n";
import { useLocale } from "@/lib/locale";
import { refreshNotifications } from "@/lib/notificationEvents";
import { maintenanceDue, type Maintenance, type MaintenanceAction } from "@/lib/maintenance";

const field = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-600 dark:bg-slate-900";
const button = "rounded-lg border border-slate-300 px-3 py-2 font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700";
const primary = "rounded-lg bg-orange-600 px-3 py-2 font-medium text-white hover:bg-orange-700";

export function MaintenanceCard({ name, initialState, initialMeter, initialToday, canEdit }: {
  name: string;
  initialState: Maintenance;
  initialMeter: { seconds: number; missing: number };
  initialToday: string;
  canEdit: boolean;
}) {
  const { t, lang } = useLocale();
  const [state, setState] = useState(initialState);
  const [meter, setMeter] = useState(initialMeter);
  const [today, setToday] = useState(initialToday);
  const [editor, setEditor] = useState<{ action: "task" | "complete" | "start"; id?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = state.tasks.find((task) => task.id === editor?.id);
  const reading = state.startHours + meter.seconds / 3600;
  const number = new Intl.NumberFormat(getIntlLocale(lang), { maximumFractionDigits: 2 });
  const calendar = new Intl.DateTimeFormat(getIntlLocale(lang), { timeZone: "UTC" });
  const date = (day: string) => calendar.format(new Date(day));
  const tasks = state.tasks.map((task) => ({ ...task, ...maintenanceDue(task, reading, today) }))
    .sort((a, b) => Number(b.due) - Number(a.due));

  async function save(action: MaintenanceAction) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/maintenance", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ printerId: state.printerId, revision: state.revision, action }),
      });
      if (!response.ok) {
        setError(t(response.status === 409 ? "maintenance.conflict" : response.status === 400 ? "maintenance.invalid" : "maintenance.failed"));
        return;
      }
      const result = await response.json();
      setState(result.state);
      setMeter(result.meter);
      refreshNotifications();
      setToday(result.today);
      setEditor(null);
    } catch (cause) {
      console.error("Maintenance update failed", cause);
      setError(t("maintenance.failed"));
    } finally {
      setBusy(false);
    }
  }

  return <section id={`printer-${state.printerId}`} className="rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm target:ring-2 target:ring-orange-500 dark:border-slate-700 dark:bg-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{name}</h2>
      <strong className="text-lg tabular-nums">{t("maintenance.meter")} · {number.format(reading)} h</strong>
    </div>
    <p className="mt-1 text-slate-600 dark:text-slate-400">
      {t("maintenance.start")}: {number.format(state.startHours)} h · {t("maintenance.automatic")}: {number.format(meter.seconds / 3600)} h
    </p>
    {meter.missing > 0 && <p className="mt-2 text-amber-700 dark:text-amber-400">{t("maintenance.missing", { count: meter.missing })}</p>}
    <fieldset disabled={busy || !!editor} className="mt-4 min-w-0">
      {canEdit && <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={() => setEditor({ action: "task" })}>{t("maintenance.add")}</button>
        <button type="button" className={button} onClick={() => setEditor({ action: "start" })}>{t("maintenance.changeStart")}</button>
      </div>}
      {!tasks.length && <p className="mt-4 text-slate-500 dark:text-slate-400">{t("maintenance.empty")}</p>}
      <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
        {tasks.map((task) => <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="break-words font-semibold">{task.name}</p>
            <p className={task.due ? "font-medium text-red-700 dark:text-red-400" : "text-slate-600 dark:text-slate-400"}>
              {t(task.due ? "maintenance.due" : "maintenance.next")}: {[
                task.nextHours !== null ? `${number.format(task.nextHours)} h` : null,
                task.nextDate ? date(task.nextDate) : null,
              ].filter(Boolean).join(` ${t("maintenance.or")} `)}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t("maintenance.since")}: {date(task.sinceDate)} · {number.format(task.sinceHours)} h
            </p>
          </div>
          {canEdit && <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => setEditor({ action: "complete", id: task.id })}>{t("maintenance.complete")}</button>
            <button type="button" className={button} onClick={() => setEditor({ action: "task", id: task.id })}>{t("maintenance.edit")}</button>
            <button type="button" className="px-2 text-red-700 dark:text-red-400" onClick={() => {
              if (window.confirm(t("maintenance.confirmRemove", { name: task.name }))) void save({ action: "remove", id: task.id });
            }}>{t("maintenance.remove")}</button>
          </div>}
        </li>)}
      </ul>
    </fieldset>
    {canEdit && editor && <form className="mt-3 rounded-lg bg-slate-50 p-4 dark:bg-slate-800"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (editor.action === "start") return void save({ action: "start", startHours: Number(data.get("start")) });
        if (editor.action === "complete" && selected) {
          return void save({ action: "complete", id: selected.id, note: String(data.get("note")) });
        }
        const hours = data.get("hours") ? Number(data.get("hours")) : null;
        const days = data.get("days") ? Number(data.get("days")) : null;
        if (!hours && !days) return setError(t("maintenance.invalid"));
        void save({ action: "task", id: selected?.id, name: String(data.get("name")), hours, days });
      }}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {editor.action === "start" ? <label className="block">{t("maintenance.start")} (h)
          <input className={field} name="start" type="number" min={0} max={1000000} step="any" required defaultValue={state.startHours} />
        </label> : editor.action === "complete" ? <label className="block">{selected?.name} · {t("maintenance.note")}
          <input className={field} name="note" maxLength={500} />
        </label> : <>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>{t("maintenance.task")}<input className={field} name="name" required maxLength={120} defaultValue={selected?.name} /></label>
            <label>{t("maintenance.hours")}<input className={field} name="hours" type="number" min={0.01} max={1000000} step="0.01" defaultValue={selected?.hours ?? ""} /></label>
            <label>{t("maintenance.days")}<input className={field} name="days" type="number" min={1} max={36500} defaultValue={selected?.days ?? ""} /></label>
          </div>
          <p>{t("maintenance.intervalHelp")}</p>
        </>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primary}>{t(editor.action === "complete" ? "maintenance.log" : "maintenance.save")}</button>
          <button type="button" className={button} onClick={() => { setEditor(null); setError(""); }}>{t("maintenance.cancel")}</button>
        </div>
      </fieldset>
    </form>}
    {error && <p role="alert" className="mt-3 text-red-700 dark:text-red-400">{error}</p>}
    <details className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-700">
      <summary className="cursor-pointer font-medium">{t("maintenance.history")} ({state.history.length})</summary>
      <ol className="mt-2 max-h-80 space-y-3 overflow-auto">
        {state.history.map((entry, index) => <li key={index} className="break-words">
          <strong>{entry.name}</strong> · {date(entry.date)} · {number.format(entry.hours)} h
          {entry.note && <p>{entry.note}</p>}
        </li>)}
      </ol>
    </details>
  </section>;
}
