"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useLocale } from "@/lib/locale";
import { getIntlLocale } from "@/lib/i18n";
import { localDateKey } from "@/lib/orderFilters";
import { alternativePrinters, calendarDay, downtimeIntervals, formatDuration, printerSuggestions, scheduleQueue, type CalendarJob } from "@/lib/orderPlanning";
import { refreshNotifications } from "@/lib/notificationEvents";
import type { Downtime, MaintenanceAction } from "@/lib/maintenance";

const field = "min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900";
const button = `${field} hover:border-orange-500 disabled:opacity-50`;
const warning = "font-medium text-red-700 dark:text-red-400";

function localInput(date: Date) {
  return `${localDateKey(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

type CalendarPrinter = { id: string; name: string; revision: number; downtimes: Downtime[] };

function DowntimeManager({ printer, canManage, now }: { printer: CalendarPrinter; canManage: boolean; now: number }) {
  const { t, lang } = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Downtime | null>();
  const stamp = new Intl.DateTimeFormat(getIntlLocale(lang), { dateStyle: "medium", timeStyle: "short" }).format;
  function save(action: MaintenanceAction) {
    setError("");
    startTransition(async () => {
      try {
        const response = await fetch("/api/maintenance", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ printerId: printer.id, revision: printer.revision, action }),
        });
        if (!response.ok) {
          setError(t(response.status === 409 ? "maintenance.conflict" : response.status === 400 ? "calendar.periodInvalid" : "calendar.failed"));
          return;
        }
        setEditing(undefined);
        router.refresh();
        refreshNotifications();
      } catch (cause) {
        console.error("Could not save printer downtime", cause);
        setError(t("calendar.failed"));
      }
    });
  }
  return <fieldset disabled={pending} className="min-w-0 space-y-2 py-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{printer.name}</strong>
      {canManage && editing === undefined && <button type="button" className={button} onClick={() => setEditing(null)}>{t("calendar.addPeriod")}</button>}
    </div>
    {printer.downtimes.map((period) => {
      const active = Date.parse(period.start) <= now && (!period.end || Date.parse(period.end) > now);
      return <div key={period.id} id={`period-${period.id}`} className="flex scroll-mt-20 flex-wrap items-center justify-between gap-2 rounded-md py-1 target:bg-amber-50 dark:target:bg-amber-950">
        <span className="min-w-0 break-words"><strong>{period.reason}</strong> · {stamp(new Date(period.start))} – {period.end ? stamp(new Date(period.end)) : t("calendar.indefinite")}</span>
        {canManage && editing === undefined && <div className="flex flex-wrap gap-2">
          {active && <button type="button" className={button} onClick={() => save({ action: "release", id: period.id })}>{t("calendar.release")}</button>}
          <button type="button" className={button} onClick={() => setEditing(period)}>{t("maintenance.edit")}</button>
          <button type="button" className={button} onClick={() => {
            if (confirm(t("calendar.deletePeriod"))) save({ action: "deleteDowntime", id: period.id });
          }}>{t("maintenance.remove")}</button>
        </div>}
      </div>;
    })}
    {canManage && editing !== undefined && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const start = new Date(String(values.get("start")));
      const end = values.get("end") ? new Date(String(values.get("end"))) : null;
      const reason = String(values.get("reason")).trim();
      if (!reason || localInput(start) !== values.get("start") || (end && (end <= start || localInput(end) !== values.get("end")))) {
        setError(t("calendar.periodInvalid"));
        return;
      }
      save({ action: "downtime", id: editing?.id, reason, start: start.toISOString(), end: end?.toISOString() ?? null });
    }}>
      <label className="min-w-0">{t("calendar.reason")}
        <input className={`${field} block w-full`} required name="reason" maxLength={120} defaultValue={editing?.reason} /></label>
      <label className="min-w-0">{t("calendar.from")}
        <input className={`${field} block w-full`} required name="start" type="datetime-local" defaultValue={localInput(new Date(editing?.start ?? now))} /></label>
      <label className="min-w-0">{t("calendar.until")}
        <input className={`${field} block w-full`} name="end" type="datetime-local" defaultValue={editing?.end ? localInput(new Date(editing.end)) : ""} /></label>
      <button className={button}>{t("maintenance.save")}</button>
      <button className={button} type="button" onClick={() => { setEditing(undefined); setError(""); }}>{t("maintenance.cancel")}</button>
    </form>}
    {error && <p role="alert" className={warning}>{error}</p>}
  </fieldset>;
}

export function ProductionCalendar({ printers, jobs, canEdit, canManageDowntime }: {
  printers: CalendarPrinter[]; jobs: CalendarJob[]; canEdit: boolean; canManageDowntime: boolean;
}) {
  const { t, lang } = useLocale();
  const router = useRouter();
  const [now, setNow] = useState<number | null>(null);
  const [week, setWeek] = useState(0);
  const [starts, setStarts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ id: string; error: string } | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 60_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);
  const ready = now !== null;
  useEffect(() => {
    if (ready && location.hash.startsWith("#job-")) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [ready]);
  if (now === null) return <h1 className="text-2xl font-semibold">{t("nav.calendar")}</h1>;
  const locale = getIntlLocale(lang);
  const dayLabel = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" }).format;
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format;
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format;
  const today = new Date(now);
  const monday = today.getDate() - ((today.getDay() + 6) % 7) + week * 7;
  const boundaries = Array.from({ length: 8 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), monday + i).getTime());
  const days = boundaries.slice(0, 7);
  const queues = printers.map((printer) => {
    const intervals = downtimeIntervals(printer.downtimes);
    return { ...printer, intervals, queue: scheduleQueue(jobs.filter((job) => job.printerId === printer.id), now, intervals) };
  });
  const unassigned = jobs.filter((job) => !printers.some((printer) => printer.id === job.printerId));
  const suggestions = printerSuggestions(jobs.map((job) => {
    const input = starts[`${job.id}-${job.updatedAt}`];
    if (input === undefined) return job;
    return { ...job, plannedStart: input || null };
  }), queues, now);

  function save(job: CalendarJob, values: FormData, suggestedPrinter?: string) {
    const input = String(values.get("start"));
    const start = input ? new Date(input) : null;
    if (start && (!Number.isFinite(start.getTime()) || localInput(start) !== input)) {
      setMessage({ id: job.id, error: "calendar.invalid" });
      return;
    }
    const plannedStart = job.plannedStart && localInput(new Date(job.plannedStart)) === input
      ? job.plannedStart : start?.toISOString() ?? null;
    setMessage(null);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/orders/${job.id}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedUpdatedAt: job.updatedAt, printerId: suggestedPrinter ?? (values.get("printer") || null),
            plannedStart }),
        });
        if (!response.ok) {
          setMessage({ id: job.id, error: response.status === 409 ? "orders.workflow.conflict" : "calendar.failed" });
          return;
        }
        router.refresh();
        refreshNotifications();
        setMessage({ id: job.id, error: "" });
      } catch (error) {
        console.error("Could not save production schedule", error);
        setMessage({ id: job.id, error: "calendar.failed" });
      }
    });
  }

  function jobRow(job: CalendarJob, slot?: ReturnType<typeof scheduleQueue>[number]) {
    const choices = suggestions.get(job.id);
    const alternatives = slot && (slot.late || slot.blocked) ? alternativePrinters(slot, queues, now!) : null;
    const best = choices?.[0];
    const key = `${job.id}-${job.updatedAt}`;
    function updateStart(value: string) {
      if (choices) setStarts((current) => ({ ...current, [key]: value }));
    }
    return <li id={`job-${job.id}`} key={`${job.id}-${job.updatedAt}`} className="scroll-mt-20 space-y-2 rounded-lg p-3 text-sm target:bg-orange-50 dark:target:bg-orange-950/30">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link className="break-words font-semibold text-orange-700 hover:underline dark:text-orange-400" href={`/orders/${job.id}`}>
          {job.customerName} · {job.id.slice(0, 8)}
        </Link>
        <span>{job.durationSeconds ? formatDuration(job.durationSeconds) : t("orders.queue.unknown")}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
        {slot && <span>{slot.start !== null && slot.end !== null ? `${timestamp(slot.start)} – ${timestamp(slot.end)}`
          : t(slot.blocked ? "calendar.unavailable" : "calendar.blocked")}</span>}
        {job.dueDate && <span className={slot?.late ? warning : ""}>
          {t("orders.dueDate")}: {date(new Date(`${job.dueDate}T00:00:00`))}{slot?.late && ` · ${t("calendar.late")}`}
        </span>}
        {slot?.shifted ? <span className={warning}>{t("calendar.afterPeriod")}</span>
          : slot?.conflict && <span className={warning}>{t("calendar.conflict")}</span>}
        {!canEdit && job.plannedStart && <span>{t("calendar.start")}: {timestamp(new Date(job.plannedStart))}</span>}
      </div>
      {alternatives && <div className="space-y-1 rounded-lg bg-amber-50 p-3 dark:bg-amber-950/40">
        <strong>{t(alternatives.length ? "calendar.alternatives" : "calendar.noAlternative")}</strong>
        {alternatives.map((choice) => <p key={choice.id}>
          {choice.name} · {timestamp(choice.end)}
          {choice.late && <span className={warning}> · {t("calendar.late")}</span>}
        </p>)}
        {alternatives.length > 0 && <p>{t("calendar.manualMove")}</p>}
      </div>}
      {choices && <div className="space-y-2 rounded-lg bg-slate-100 p-3 dark:bg-slate-800">
        <strong>{best?.end != null ? t("calendar.best", { printer: best.name, end: timestamp(best.end) }) : t("calendar.noEstimate")}</strong>
        <details>
          <summary className="cursor-pointer">{t("calendar.compare")}</summary>
          <dl className="mt-2 space-y-1 tabular-nums">
            {choices.map((choice) => <div key={choice.id} className="flex flex-wrap justify-between gap-2">
              <dt className="break-words">{choice.name}</dt>
              <dd>{choice.end === null ? t("calendar.uncertain") : timestamp(choice.end)}</dd>
            </div>)}
          </dl>
        </details>
        <p className="text-slate-600 dark:text-slate-400">{t("calendar.compatibility")}</p>
      </div>}
      {canEdit && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
        save(job, new FormData(event.currentTarget), submitter?.dataset.printer);
      }}>
        <label className="min-w-0">{t("orders.queue.printer")}
          <select name="printer" className={`${field} block w-full`} defaultValue={slot ? job.printerId ?? "" : ""}>
            <option value="">{t("orders.queue.unassigned")}</option>
            {printers.map((printer) => <option key={printer.id} value={printer.id}>{printer.name}</option>)}
          </select>
        </label>
        <label className="min-w-0">{t("calendar.start")}
          <input className={`${field} block w-full`} type="datetime-local" name="start"
            onChange={(event) => updateStart(event.currentTarget.value)}
            defaultValue={job.plannedStart ? localInput(new Date(job.plannedStart)) : ""} />
        </label>
        <button className={button} type="button" onClick={(event) => {
          const input = event.currentTarget.form?.elements.namedItem("start");
          if (input instanceof HTMLInputElement) input.value = "";
          updateStart("");
        }}>{t("calendar.auto")}</button>
        <button disabled={pending} className="rounded-md bg-orange-700 px-3 py-2 text-white hover:bg-orange-800 disabled:opacity-50">{t("buy.save")}</button>
        {best?.end != null && <button type="submit" disabled={pending} data-printer={best.id} className={button}>
          {t("calendar.assign", { printer: best.name })}
        </button>}
      </form>}
      {message?.id === job.id && <p role="status" className={message.error ? warning : "text-green-700 dark:text-green-400"}>
        {t(message.error || "calendar.saved")}
      </p>}
    </li>;
  }

  return <div className="min-w-0 space-y-5">
    <div>
      <h1 className="text-2xl font-semibold">{t("nav.calendar")}</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("calendar.help")}</p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} aria-label={t("calendar.previous")} onClick={() => setWeek(week - 1)}>←</button>
      <button type="button" className={button} onClick={() => setWeek(0)}>{t("calendar.current")}</button>
      <button type="button" className={button} aria-label={t("calendar.next")} onClick={() => setWeek(week + 1)}>→</button>
      <strong aria-live="polite">{date(days[0])} – {date(days[6])}</strong>
    </div>
    {queues.length === 0 ? <p>{t("calendar.noPrinters")}</p> :
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
        <table className="w-full table-fixed text-left text-sm tabular-nums" style={{ minWidth: "66rem" }}>
          <thead><tr><th className="p-3">{t("orders.queue.printer")}</th>
            {days.map((day) => <th key={day} className={`p-3 ${localDateKey(new Date(day)) === localDateKey(today) ? "text-orange-700 dark:text-orange-400" : ""}`}>{dayLabel(day)}</th>)}
          </tr></thead>
          <tbody>{queues.map(({ id, name, queue, intervals }) => <tr key={id} className="border-t align-top dark:border-slate-700">
            <th scope="row" className="sticky left-0 break-words bg-white p-3 dark:bg-slate-900">{name}</th>
            {days.map((day, index) => {
              const end = boundaries[index + 1];
              const cell = calendarDay(queue, day, end, now, intervals);
              return <td key={day} className="space-y-2 border-l border-slate-200 p-2 dark:border-slate-700">
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  {end <= now ? "–" : cell.free === null ? t("calendar.uncertain") : t("calendar.free", { duration: formatDuration(Math.floor(cell.free / 60) * 60) })}
                </div>
                {[...cell.outages, ...cell.jobs].sort((a, b) => a.start - b.start).map((job) => "reason" in job ?
                  <a key={`period-${job.id}`} href={`#period-${job.id}`}
                  className="block break-words rounded-md border-l-4 border-slate-500 bg-slate-100 p-2 text-xs hover:underline dark:bg-slate-800">
                  <strong>{t("calendar.downtime")}: {job.reason}</strong>
                  <span className="block">{time(job.start)} – {job.end === end ? "24:00" : time(job.end)}</span>
                </a> : <a key={job.id} href={`#job-${job.id}`}
                  className={`block break-words rounded-md border-l-4 p-2 text-xs hover:underline ${job.late
                    ? "border-red-600 bg-red-50 dark:bg-red-950/50" : job.conflict || job.shifted ? "border-amber-500 bg-amber-50 dark:bg-amber-950/50"
                    : "border-sky-600 bg-sky-50 dark:bg-sky-950/50"}`}>
                  <strong>{job.customerName}</strong>
                  <span className="block">{time(job.start)} – {job.end === end ? "24:00" : time(job.end)}</span>
                  {job.late && <span className="block">{t("calendar.late")}</span>}
                  {(job.conflict || job.shifted) && <span className="block">{t("calendar.shifted")}</span>}
                </a>)}
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>}
    {printers.some((printer) => canManageDowntime || printer.downtimes.length) && <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <h2 className="text-lg font-semibold">{t("calendar.periods")}</h2>
      <p className="text-sm text-slate-600 dark:text-slate-400">{t("calendar.periodHelp")}</p>
      <div className="divide-y dark:divide-slate-700">
        {printers.filter((printer) => canManageDowntime || printer.downtimes.length).map((printer) =>
          <DowntimeManager key={printer.id} printer={printer} canManage={canManageDowntime} now={now} />)}
      </div>
    </section>}
    <h2 className="text-lg font-semibold">{t("calendar.jobs")}</h2>
    {!jobs.length && <p>{t("orders.queue.empty")}</p>}
    {unassigned.length > 0 && <section>
      <h3 className="font-medium">{t("orders.queue.unassigned")}</h3>
      <ul className="divide-y dark:divide-slate-700">{unassigned.map((job) => jobRow(job))}</ul>
    </section>}
    {queues.filter(({ queue }) => queue.length).map(({ id, name, queue }) => <section key={id}>
      <h3 className="font-medium">{name}</h3>
      <ul className="divide-y dark:divide-slate-700">{queue.map((job) => jobRow(job, job))}</ul>
    </section>)}
  </div>;
}
