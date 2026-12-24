"use client";

import { useMemo, useState } from "react";
import { getIntlLocale } from "@/lib/i18n";
import { useLocale } from "@/lib/locale";
import { calculateProductionStatistics, previousProductionPeriod, productionChange, type ProductionRecord } from "@/lib/statistics";

const metrics = [
  ["revenue", "stats.netRevenue"],
  ["actualCost", "stats.actualCost"],
  ["actualProfit", "stats.actualProfit"],
  ["failureCount", "actuals.failures"],
  ["failureCost", "stats.failureCost"],
] as const;

export function ProductionStatistics({ records, today }: {
  records: ProductionRecord[];
  today: string;
}) {
  const { lang, t } = useLocale();
  const [metric, setMetric] = useState<(typeof metrics)[number][0]>("revenue");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalid = !!to && from > to;
  const { completed, included, groups } = useMemo(
    () => calculateProductionStatistics(records, from, to), [records, from, to]);
  const previous = useMemo(() => previousProductionPeriod(records, from, to), [records, from, to]);
  const locale = getIntlLocale(lang);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
  const calendar = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateClass = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-600 dark:bg-slate-900";
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <h2 className="text-lg font-semibold">{t("stats.production")}</h2>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <label>{t("stats.from")} <input type="date" className={dateClass} value={from}
          onChange={(event) => setFrom(event.target.value)} /></label>
        <label>{t("stats.to")} <input type="date" className={dateClass} value={to}
          onChange={(event) => setTo(event.target.value)} /></label>
        <button type="button" className="hover:underline" onClick={() => {
          setFrom(new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10));
          setTo(today);
        }}>{t("stats.last30")}</button>
        <button type="button" className="hover:underline" onClick={() => {
          setFrom(`${today.slice(0, 4)}-01-01`);
          setTo(today);
        }}>{t("stats.thisYear")}</button>
        <button type="button" className="hover:underline" onClick={() => {
          setFrom("");
          setTo("");
        }}>{t("stats.allTime")}</button>
      </div>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
        {invalid ? <span role="alert" className="text-red-600 dark:text-red-400">{t("stats.invalidRange")}</span>
          : t("stats.coverage", { included, completed })}
      </p>
      {!invalid && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        {previous ? t("stats.previousPeriod", {
          from: calendar.format(new Date(previous.first)), to: calendar.format(new Date(previous.last)),
          included: previous.included, completed: previous.completed,
        }) : t("stats.compareHint")}
      </p>}
      {!invalid && !included && <p className="mt-2 text-sm">{t(completed ? "stats.noActuals" : "stats.noOrders")}</p>}
      {groups.map((group) => {
        const baseline = previous?.groups.find((entry) => entry.currency === group.currency);
        const currencyFormat = new Intl.NumberFormat(locale, { style: "currency", currency: group.currency });
        const money = currencyFormat.format;
        const rounded = new Intl.NumberFormat("en-US", {
          useGrouping: false, maximumFractionDigits: currencyFormat.resolvedOptions().maximumFractionDigits,
        });
        function comparison(key: (typeof metrics)[number][0]) {
          if (!baseline) return null;
          const format = key === "failureCount" ? number.format : money;
          const before = Number(rounded.format(baseline[key]));
          const { ratio, difference, favorable } = productionChange(key, Number(rounded.format(group[key])), before);
          const color = !difference ? "text-slate-500 dark:text-slate-400"
            : favorable ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400";
          return (
            <span className="mt-1 block text-xs tabular-nums">
              <span className={`block font-medium ${color}`}>
                {!difference ? t("stats.unchanged") : <>
                  {difference > 0 ? "↑ " : "↓ "}
                  {ratio === null || Math.abs(ratio) < 0.0005 ? format(Math.abs(difference)) : percent.format(ratio)}
                  {" · "}{t(favorable ? "stats.favorable" : "stats.unfavorable")}
                </>}
              </span>
              <span className="text-slate-500 dark:text-slate-400">{t("stats.before", { value: format(before) })}</span>
            </span>
          );
        }
        const points = [...group.trend].sort(([a], [b]) => b.localeCompare(a));
        const peak = points.reduce((max, [, point]) => Math.max(max, Math.abs(point[metric])), 0);
        const date = new Intl.DateTimeFormat(locale, {
          year: "numeric", month: "short", day: points[0][0].length === 10 ? "numeric" : undefined, timeZone: "UTC",
        });
        return (
          <div key={group.currency} className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
            {(groups.length > 1 || previous) && <h3 className="mb-3 text-sm font-semibold">
              {group.currency} · {t("stats.orderCount", { count: group.orders })}
            </h3>}
            {previous && !baseline && <p className="mb-2 text-sm text-slate-500 dark:text-slate-400">
              {t("stats.noBaseline", { currency: group.currency })}
            </p>}
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
              {metrics.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}
                  className="rounded-lg border border-transparent p-2 text-left hover:bg-slate-50 aria-pressed:border-orange-500 dark:hover:bg-slate-800">
                  <span className="text-sm text-slate-500 dark:text-slate-400">{t(label)}</span>
                  <span className={`mt-1 block break-words text-lg font-semibold tabular-nums ${group[key] < 0 ? "text-red-600 dark:text-red-400" : ""}`}>
                    {key === "failureCount" ? number.format(group[key]) : money(group[key])}
                  </span>
                  {comparison(key)}
                </button>
              ))}
            </div>
            <p className="my-3 text-xs text-slate-500 dark:text-slate-400">{t("stats.trendHelp")}</p>
            <ul className="max-h-72 space-y-2 overflow-y-auto text-sm tabular-nums" aria-live="polite">
              {points.map(([period, point]) => (
                <li key={period} className="grid grid-cols-[7rem_1fr_auto] items-center gap-2">
                  <time dateTime={period}>{date.format(new Date(period))}</time>
                  <div aria-hidden="true" className="h-3 rounded bg-slate-100 dark:bg-slate-800">
                    <div className={`h-full rounded ${point[metric] < 0 ? "bg-red-500" : "bg-orange-500"}`}
                      style={{ width: `${peak ? Math.abs(point[metric]) / peak * 100 : 0}%` }} />
                  </div>
                  <span className="min-w-20 text-right">{metric === "failureCount" ? number.format(point[metric]) : money(point[metric])}</span>
                </li>
              ))}
            </ul>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full text-right text-sm tabular-nums">
                  <thead><tr className="text-slate-500 dark:text-slate-400">
                    <th className="text-left">{group.currency}</th>
                    <th className="px-3">{t("actuals.plan")}</th>
                    <th className="px-3">{t("actuals.actual")}</th>
                    <th>{t("stats.difference")}</th>
                  </tr></thead>
                  <tbody>{([
                    ["actuals.total", group.plannedCost, group.actualCost],
                    ["actuals.profit", group.plannedProfit, group.actualProfit],
                  ] as const).map(([label, planned, actual]) => (
                    <tr key={label} className="border-t border-slate-200 dark:border-slate-700">
                      <th scope="row" className="py-2 text-left font-medium">{t(label)}</th>
                      <td className="whitespace-nowrap px-3">{money(planned)}</td>
                      <td className="whitespace-nowrap px-3">{money(actual)}</td>
                      <td className="whitespace-nowrap">{money(actual - planned)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {group.failureCount > 0 && <details className="mt-4 text-sm">
                <summary className="cursor-pointer font-medium">
                  {t("stats.failureReasons")} · {number.format(group.failureMinutes)} min · {number.format(group.failureGrams)} g
                </summary>
                <ul className="mt-2 space-y-2">
                  {[...group.reasons.values()].sort((a, b) => b.cost - a.cost).map((reason) => (
                    <li key={reason.label} className="flex justify-between gap-4">
                      <span className="min-w-0 break-words">{reason.count} × {reason.label}</span>
                      <span className="whitespace-nowrap tabular-nums">{money(reason.cost)}</span>
                    </li>
                  ))}
                </ul>
              </details>}
          </div>
        );
      })}
      <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">{t("stats.productionNote")}</p>
    </section>
  );
}
