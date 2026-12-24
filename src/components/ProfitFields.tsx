"use client";

import { useState } from "react";
import { useLocale } from "@/lib/locale";
import type { PrintCostInputs } from "@/lib/types";

export function ProfitFields({ inputs, inputClass, onMode, onRate, derivedRate, maxMarkup }: {
  inputs: Pick<PrintCostInputs, "profitMode" | "marginPercent">;
  inputClass: string;
  onMode: (mode: "markup" | "margin") => void;
  onRate: (rate: number) => void;
  derivedRate?: string;
  maxMarkup: number;
}) {
  const { t } = useLocale();
  const [invalid, setInvalid] = useState(false);
  const margin = inputs.profitMode === "margin";
  const max = margin ? 99.99 : maxMarkup;
  return <>
    <label className="text-sm font-medium">
      {t("cost.profitMode")}
      <select className={inputClass} value={inputs.profitMode ?? "markup"}
        onChange={(event) => {
          setInvalid(false);
          onMode(event.target.value === "margin" ? "margin" : "markup");
        }}>
        <option value="markup">{t("cost.markupBasis")}</option>
        <option value="margin" disabled={inputs.marginPercent >= 100}>{t("cost.marginBasis")}</option>
      </select>
      {inputs.marginPercent >= 100 && <span className="text-xs">{t("cost.marginLimit")}</span>}
    </label>
    <label className="text-sm font-medium">
      {t(margin ? "cost.profitMargin" : "cost.markup")} (%)
      {derivedRate !== undefined
        ? <input className={inputClass} readOnly value={derivedRate} />
        : <input type="number" min={0} max={max} step="any" className={inputClass}
            value={inputs.marginPercent}
            onChange={(event) => {
              const rate = event.target.value === "" ? 0 : event.target.valueAsNumber;
              const rejected = !Number.isFinite(rate) || rate < 0 || rate > max;
              setInvalid(rejected);
              if (!rejected) onRate(rate);
            }} />}
      {invalid && <span role="alert" className="text-xs text-red-600 dark:text-red-400">
        {t("cost.rateLimit", { max })}
      </span>}
    </label>
  </>;
}
