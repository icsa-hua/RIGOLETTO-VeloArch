// Library › Calibration: the calibration status of every IP card's cost model and function entries, a fit of uploaded
// calibration data (or the engine's synthetic example) with errors before and after and a measured-against-model chart,
// and applying a fit to a study's data. Nothing is written by a fit; the base data is never calibrated here.
// Route: #/library/calibration.
import { html, useEffect, useMemo, useRef, useState } from "../../lib/preact.js";
import { air } from "../../lib/api.js";
import { DASH, fmtElapsed, fmtInt, fmtNum, fmtPct, fmtSI, isNum, plural } from "../../lib/format.js";
import { Chart } from "../../lib/charts.js";
import { ProvBadge, useAirData } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Callout,
  Card,
  ColumnsMenu,
  Details,
  EmptyState,
  ErrorPanel,
  Field,
  FileDrop,
  Icon,
  Loading,
  PageHeader,
  Pager,
  Progress,
  SearchInput,
  Section,
  Segmented,
  Select,
  Stat,
  Table,
  Toolbar,
  InfoTip,
  confirm,
  icon,
  toast,
  visibleColumns,
} from "../../lib/components.js";
import { LIB, Markdown, QVal, ScopeNote, WHY, engineText, errorText, fmtExact, sourceWord, useScope, useShownColumns, useWrite } from "./data_common.js";

const STATUS = {
  calibrated: { icon: icon("circle-check"), label: "Calibrated" },
  partly: { icon: icon("circle-dot"), label: "Partly" },
  uncalibrated: { icon: icon("circle"), label: "Not calibrated" },
};

function StatusMark({ status, synthetic }) {
  const s = STATUS[status] || { icon: icon("circle"), label: status || DASH };
  return html`<span class="row gap-6 dd-nowrap">
    <span class=${status === "uncalibrated" ? "status status-muted" : "status"}><${Icon} name=${s.icon} size=${14} />${s.label}</span>
    ${synthetic ? html`<span class="dd-synthetic" data-tip="Fitted to synthetic data, not measurements">SYNTHETIC</span>` : null}
  </span>`;
}

const errPair = (before, after) =>
  isNum(before) || isNum(after) ? html`<span class="num dd-nowrap">${fmtPct(before)}<span class="dd-arrow">→</span>${fmtPct(after)}</span>` : html`<span class="dash">${DASH}</span>`;

const KIND_WORDS = { layers: "per-layer cost model", accelerator: "accelerator", software: "software", isa_extension: "ISA extension" };

function Target({ fn, kind }) {
  if (!fn) return html`<span>Per-layer cost model</span>`;
  return html`<div><span class="mono small">${fn}</span>${kind ? html`<span class="dd-field-label">${KIND_WORDS[kind] || String(kind).replace(/_/g, " ")}</span>` : null}</div>`;
}

/** A measured quantity in its unit, with SI prefixes where the unit allows them. */
function fmtMeasure(v, unit) {
  if (!isNum(v)) return DASH;
  const u = String(unit || "");
  const scale = { pJ: [1e-12, "J"], nJ: [1e-9, "J"], uJ: [1e-6, "J"], mJ: [1e-3, "J"], J: [1, "J"], s: [1, "s"], ms: [1e-3, "s"], us: [1e-6, "s"], ns: [1e-9, "s"] }[u];
  if (scale) return fmtSI(v * scale[0], scale[1]);
  if (u === "cycle" || u === "cycles") return `${fmtSI(v, "")} cycles`.replace(/\s+/, " ");
  return `${fmtNum(v, 4)}${u ? ` ${u}` : ""}`;
}

// ------------------------------------------------------------------------------------------------ status
const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "calibrated", label: "Calibrated" },
  { value: "partly", label: "Partly" },
  { value: "uncalibrated", label: "Not calibrated" },
];
const PAGE = 25;

function StatusSection({ scope }) {
  const { data, error, loading, reload } = useAirData("/api/calibration/status");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [shownCols, setShownCols] = useShownColumns("calibration-status", ["target", "status", "points", "time", "source"]);
  const rows = (data && data.rows) || [];
  const counts = (data && data.counts) || {};
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => (filter === "all" || r.status === filter) && (!q || `${r.pe} ${r.name} ${r.function || ""} ${r.note || ""}`.toLowerCase().includes(q)));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const current = Math.min(page, pages);
  useEffect(() => setPage(1), [query, filter]);

  const columns = [
    {
      key: "name",
      label: "IP card",
      render: (r) => html`<div class="dd-namecell"><a href=${LIB.card(r.pe)} class="dd-name">${r.name || r.pe}</a><div class="dd-sub mono">${r.pe}</div></div>`,
    },
    { key: "target", label: "Target", render: (r) => (r.kind ? html`<${Target} fn=${r.function} kind=${r.kind} />` : html`<span class="muted">Nothing to calibrate</span>`) },
    { key: "status", label: "Status", render: (r) => (r.kind ? html`<${StatusMark} status=${r.status} synthetic=${r.synthetic} />` : html`<span class="dash">${DASH}</span>`) },
    { key: "points", label: "Points", title: "Time / energy measurements behind the fit", align: "right", render: (r) => (r.n_time || r.n_energy ? `${fmtInt(r.n_time)} / ${fmtInt(r.n_energy)}` : html`<span class="dash">${DASH}</span>`) },
    { key: "time", label: "Time error", title: "RMS error of the modelled time, before → after the fit", align: "right", render: (r) => errPair(r.time_rms_before, r.time_rms_after) },
    { key: "loo", label: "Leave-one-out", title: "Time error when each point is predicted from the others", align: "right", render: (r) => (isNum(r.time_loo) ? fmtPct(r.time_loo) : null) },
    { key: "energy", label: "Energy error", title: "RMS error of the modelled energy after the fit", align: "right", render: (r) => (isNum(r.energy_rms_after) ? fmtPct(r.energy_rms_after) : null) },
    {
      key: "source",
      label: "Fitted from",
      render: (r) => (r.source ? html`<span class="row gap-6"><${ProvBadge} source=${r.source} reference=${r.result} />${sourceWord[r.source] || r.source}</span>` : null),
    },
    {
      key: "note",
      label: "Note",
      truncate: true,
      render: (r) => {
        const t = r.kind && KIND_WORDS[r.kind] === engineText(r.note) ? "" : engineText(r.note || "");
        return t ? html`<span class="muted" data-tip=${t}>${t.charAt(0).toUpperCase() + t.slice(1)}</span>` : null;
      },
    },
  ];

  return html`<${Section}
    title=${html`Calibration status<${InfoTip} text="Every cost model and function entry of the IP cards. A value counts as calibrated only when every entry behind it is a measurement." />`}
  >
    ${error && !data
      ? html`<${ErrorPanel} title="The calibration status could not be loaded" error=${error} onRetry=${reload} />`
      : !data
        ? html`<${Loading} label="Loading the calibration status…" />`
        : html`
            <div class="stat-grid dd-stats-4 mb-16">
              <${Stat} label="Calibrated" value=${fmtInt(counts.calibrated || 0)} icon="circle-check" title=${`of ${plural(rows.length, "target")}`} />
              <${Stat} label="Partly calibrated" value=${fmtInt(counts.partly || 0)} icon="circle-dot" title="Some entries are not measurements" />
              <${Stat} label="Not calibrated" value=${fmtInt(counts.uncalibrated || 0)} icon="circle" title=${isNum(counts.nothing) ? `${fmtInt(counts.nothing)} cards have nothing to calibrate` : undefined} />
              <${Stat} label="IP cards" value=${fmtInt(counts.cards || 0)} icon="package" title=${isNum(counts.layers) ? `${fmtInt(counts.layers)} cost models, ${fmtInt(counts.functions || 0)} function entries` : undefined} />
            </div>
            <${Toolbar}>
              <${SearchInput} value=${query} onChange=${setQuery} placeholder="Search IP cards or functions" ariaLabel="Search the calibration status" class="dd-search" />
              <${Segmented} size="sm" value=${filter} onChange=${setFilter} options=${STATUS_FILTERS} ariaLabel="Status" />
              <span class="dd-count">${shown.length === rows.length ? plural(rows.length, "target") : `${fmtInt(shown.length)} of ${fmtInt(rows.length)}`}</span>
              <${ColumnsMenu} columns=${columns} shown=${shownCols} onChange=${setShownCols} fixed=${["name"]} />
            </${Toolbar}>
            <${Loading} loading=${loading}>
              <${Table}
                columns=${visibleColumns(columns, shownCols, ["name"])}
                rows=${shown.slice((current - 1) * PAGE, current * PAGE)}
                rowKey=${(r, i) => `${r.pe}|${r.function}|${r.target}|${i}`}
                ariaLabel="Calibration status"
                empty="Nothing matches."
              />
              ${shown.length > PAGE ? html`<${Pager} page=${current} pageSize=${PAGE} total=${shown.length} onPage=${setPage} />` : null}
            </${Loading}>
          `}
  </${Section}>`;
}

// ------------------------------------------------------------------------------------------------ fit result
function scatterOption(points, unit) {
  const all = points.flatMap((p) => [p.measured, p.model, p.fitted]).filter((v) => isNum(v) && v > 0);
  if (!all.length) return null;
  const lo = Math.min(...all) / 1.4;
  const hi = Math.max(...all) * 1.4;
  const fmt = (v) => fmtMeasure(v, unit);
  return {
    grid: { left: 4, right: 24, top: 12, bottom: 30 },
    xAxis: { type: "log", name: `Measured (log scale)`, min: lo, max: hi, valueFormatter: fmt, axisLabel: { formatter: (v) => fmt(v), showMinLabel: false, showMaxLabel: false } },
    yAxis: { type: "log", name: `Model (log scale)`, min: lo, max: hi, valueFormatter: fmt, axisLabel: { formatter: (v) => fmt(v), showMinLabel: false, showMaxLabel: false } },
    legend: { data: ["After the fit", "Before the fit", "Model = measured"] },
    tooltip: { trigger: "item" },
    series: [
      { type: "line", name: "Model = measured", identity: 1, showSymbol: false, lineStyle: { type: [6, 4] }, data: [[lo, lo], [hi, hi]], tooltip: { show: false }, z: 1 },
      { type: "scatter", name: "Before the fit", identity: 2, symbol: "circle", symbolSize: 10, data: points.filter((p) => p.model > 0 && p.measured > 0).map((p) => ({ name: p.entry_id, value: [p.measured, p.model] })), z: 2 },
      { type: "scatter", name: "After the fit", identity: 0, symbol: "diamond", symbolSize: 11, data: points.filter((p) => p.fitted > 0 && p.measured > 0).map((p) => ({ name: p.entry_id, value: [p.measured, p.fitted] })), z: 3 },
    ],
  };
}

function ScatterCard({ result, names }) {
  const scatter = result.scatter || [];
  const keyOf = (s) => s.key || s.pe;
  const withPoints = scatter.filter((s) => (s.points || []).length);
  const [key, setKey] = useState(withPoints.length ? keyOf(withPoints[0]) : scatter.length ? keyOf(scatter[0]) : "");
  const chosen = scatter.find((s) => keyOf(s) === key) || null;
  const quantities = chosen ? [...new Set((chosen.points || []).map((p) => p.quantity))] : [];
  const [quantity, setQuantity] = useState("time");
  const q = quantities.includes(quantity) ? quantity : quantities[0] || "time";
  const points = chosen ? chosen.points.filter((p) => p.quantity === q) : [];
  const unit = (points.length && points[0].unit) || (q === "time" ? "s" : "pJ");
  const option = useMemo(() => scatterOption(points, unit), [key, q, result]);
  const label = (s) => {
    const name = names[s.pe] || s.pe;
    return `${name}${s.function ? ` · ${s.function}` : ""} (${plural((s.points || []).length, "point")})`;
  };
  const fmt = (v) => fmtMeasure(v, unit);
  const table = {
    columns: [
      { key: "entry_id", label: "Entry", render: (p) => html`<span class="mono small">${p.entry_id}</span>` },
      ...(chosen && chosen.function ? [{ key: "message_bytes", label: "Message", align: "right", render: (p) => (isNum(p.message_bytes) ? `${fmtExact(p.message_bytes)} B` : null) }] : []),
      { key: "measured", label: "Measured", align: "right", render: (p) => fmt(p.measured) },
      { key: "model", label: "Model", align: "right", render: (p) => fmt(p.model) },
      { key: "fitted", label: "Fitted", align: "right", render: (p) => fmt(p.fitted) },
      { key: "error_before", label: "Error before", align: "right", render: (p) => fmtPct(p.error_before) },
      { key: "error_after", label: "Error after", align: "right", render: (p) => fmtPct(p.error_after) },
    ],
    rows: points,
    rowKey: "entry_id",
  };
  return html`<${Card} title=${html`Measured against model<${InfoTip} text="On the dashed line the model equals the measurement. The fit should move the points onto it." />`}>
    <div class="dd-chart-controls">
      <${Field} label="Target">
        <${Select}
          value=${key}
          options=${scatter.map((s) => ({ value: keyOf(s), label: label(s), disabled: !(s.points || []).length }))}
          onChange=${setKey}
        />
      </${Field}>
      <${Field} label="Quantity">
        <${Segmented}
          value=${q}
          onChange=${setQuantity}
          options=${[
            { value: "time", label: "Time", disabled: !quantities.includes("time") },
            { value: "energy", label: "Energy", disabled: !quantities.includes("energy") },
          ]}
          ariaLabel="Quantity"
        />
      </${Field}>
    </div>
    ${option
      ? html`<${Chart} option=${option} height=${380} ariaLabel=${`Model against measured ${q} for ${chosen ? label(chosen) : ""}`} table=${table} />`
      : html`<${EmptyState} compact icon="chart-scatter" title="No points to plot" />`}
  </${Card}>`;
}

const perPeColumns = (names, synthetic, skipped) => [
  {
    key: "pe_ref",
    label: "IP card",
    render: (c) => html`<div class="dd-namecell"><a href=${LIB.card(c.pe_ref)} class="dd-name">${names[c.pe_ref] || c.pe_ref}</a><div class="dd-sub mono">${c.pe_ref}</div></div>`,
  },
  { key: "target", label: "Target", render: (c) => html`<${Target} fn=${c.function} kind=${c.function ? c.realisation : null} />` },
  { key: "status", label: "Status", render: (c) => html`<${StatusMark} status=${c.status} synthetic=${c.synthetic && !synthetic} />` },
  { key: "points", label: "Points", title: "Time / energy points", align: "right", render: (c) => `${fmtInt(c.n_time)} / ${fmtInt(c.n_energy)}` },
  { key: "a", label: "Time factor", title: "a: time = a × model + b", align: "right", render: (c) => html`<${QVal} q=${c.time_factor} digits=${3} />` },
  { key: "b", label: "Offset", title: "b: a fixed time added to the model", align: "right", render: (c) => html`<${QVal} q=${c.time_offset} digits=${3} />` },
  { key: "g", label: "Energy factor", title: "g: energy = g × model", align: "right", render: (c) => html`<${QVal} q=${c.energy_factor} digits=${3} />` },
  { key: "time", label: "Time error", title: "RMS error before → after the fit", align: "right", render: (c) => errPair(c.time_rms_before, c.time_rms_after) },
  { key: "loo", label: "Leave-one-out", align: "right", render: (c) => (isNum(c.time_loo) ? fmtPct(c.time_loo) : null) },
  skipped
    ? { key: "skipped", label: "Skipped", truncate: true, render: (c) => ((c.skipped || []).length ? html`<span class="muted" data-tip=${c.skipped.map(engineText).join("\n")}>${plural(c.skipped.length, "entry", "entries")}</span>` : null) }
    : null,
].filter(Boolean);

function FitResult({ fit, data, scope, onDiscard }) {
  const write = useWrite();
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(null);
  const [applyError, setApplyError] = useState(null);
  const [fitCols, setFitCols] = useShownColumns("calibration-fit", ["target", "status", "points", "a", "time"]);
  const r = fit.result || {};
  const perPe = r.per_pe || [];
  const names = useMemo(() => Object.fromEntries((fit.status || []).map((s) => [s.pe, s.name])), [fit]);
  const calibrated = perPe.filter((c) => c.status === "calibrated").length;
  const before = perPe.map((c) => c.time_rms_before).filter(isNum);
  const after = perPe.map((c) => c.time_rms_after).filter(isNum);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const fitColumns = perPeColumns(names, fit.synthetic, perPe.some((c) => (c.skipped || []).length));

  const apply = async () => {
    const where = scope.isBase ? "a study's data (you choose the study next)" : `the data of study “${scope.studyName || scope.label}”`;
    const ok = await confirm({
      title: fit.synthetic ? "Apply synthetic calibration?" : "Apply the calibration?",
      message: fit.synthetic
        ? `The IP cards in ${where} will carry this calibration, which comes from synthetic data and not from measurements. Its values stay assumptions labelled SYNTHETIC. The base data does not change.`
        : `The fitted correction factors are written into the IP cards of ${where}. The base data does not change.`,
      confirmLabel: fit.synthetic ? "Apply synthetic calibration" : "Apply",
      danger: !!fit.synthetic,
    });
    if (!ok) return;
    setApplying(true);
    setApplyError(null);
    try {
      const res = await write("/calibration", { scenario: scope.scenario, data }, { reason: WHY.calibration });
      if (res === null) return;
      setApplied(res);
      toast.success(`Calibration applied to ${plural((res.cards || []).length, "IP card")}.`);
    } catch (err) {
      setApplyError(err);
    } finally {
      setApplying(false);
    }
  };

  return html`
    <${Section}
      class="mt-24"
      title=${html`Fit result<${InfoTip} text=${`${fit.data ? `${fit.data.name || fit.data.id} · ${plural(fit.data.entries || 0, "entry", "entries")}. ` : ""}Nothing is written until you apply it.`} />`}
      actions=${html`
        <${Button} variant="ghost" icon="x" onClick=${onDiscard}>Discard</${Button}>
        <${Button} variant="primary" icon="check" loading=${applying} disabled=${!!applied} onClick=${apply}>${applied ? "Applied" : scope.isBase ? "Apply to a study…" : "Apply to study data"}</${Button}>
      `}
    >
      ${applyError
        ? html`<${Callout} kind="error" title="The calibration was not applied" class="mb-16">${errorText(applyError)}</${Callout}>`
        : applied
          ? html`<${Callout} kind="success" title=${`Applied to ${plural((applied.cards || []).length, "IP card")}`} class="mb-16">
              ${(applied.cards || []).map((id, i) => html`${i ? ", " : ""}<a href=${LIB.card(id)}>${names[id] || id}</a>`)}
            </${Callout}>`
          : fit.synthetic
            ? html`<${Callout} kind="warning" class="mb-16" title="Synthetic data, not measurements" />`
            : null}
      <div class="stat-grid dd-stats-4 mb-16">
        <${Stat} label="Targets fitted" value=${fmtInt(perPe.length)} icon="target" title=${`${fmtInt(calibrated)} fully calibrated`} />
        <${Stat} label="Entries" value=${fmtInt(fit.data ? fit.data.entries : null)} icon="file-json" title=${fit.synthetic ? "Synthetic" : "Measurements"} />
        <${Stat} label="Time error before" value=${isNum(mean(before)) ? fmtPct(mean(before)) : DASH} title="Mean RMS error of the model" />
        <${Stat} label="Time error after" value=${isNum(mean(after)) ? fmtPct(mean(after)) : DASH} title="With the fitted factors" />
      </div>
      <div class="row gap-8 mb-8"><span class="spacer"></span><${ColumnsMenu} columns=${fitColumns} shown=${fitCols} onChange=${setFitCols} fixed=${["pe_ref"]} /></div>
      <${Table} columns=${visibleColumns(fitColumns, fitCols, ["pe_ref"])} rows=${perPe} rowKey=${(c, i) => `${c.pe_ref}|${c.function || ""}|${i}`} ariaLabel="Fit per target" />
    </${Section}>
    <div class="mt-24"><${ScatterCard} result=${fit} names=${names} /></div>
    ${fit.markdown
      ? html`<div class="mt-16"><${Details} summary="Report of the fit"><${Markdown} text=${fit.markdown} /></${Details}></div>`
      : null}
  `;
}

// ------------------------------------------------------------------------------------------------ page
export default function CalibrationPage() {
  const scope = useScope();
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(null); // "file" | "example"
  const [started, setStarted] = useState(0);
  const [now, setNow] = useState(0);
  const [error, setError] = useState(null);
  const [lastRun, setLastRun] = useState(null);
  const [fit, setFit] = useState(null);
  const [data, setData] = useState(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [busy]);

  const runFit = async (kind, load) => {
    const mine = ++seq.current;
    setBusy(kind);
    setStarted(Date.now());
    setNow(Date.now());
    setError(null);
    setLastRun(() => () => runFit(kind, load));
    try {
      const d = await load();
      const res = await air.post("/api/calibration/fit", { scenario: scope.scenario, data: d });
      if (mine !== seq.current) return;
      setData(d);
      setFit(res);
    } catch (err) {
      if (mine === seq.current) setError(err);
    } finally {
      if (mine === seq.current) setBusy(null);
    }
  };

  const fromFile = (f) => {
    setFile(f);
    if (!f) return;
    runFit("file", async () => {
      let text;
      try {
        text = await f.text();
      } catch {
        throw new Error(`“${f.name}” could not be read.`);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`“${f.name}” is not a JSON file. Calibration data is a JSON document of the exploration engine.`);
      }
    });
  };
  const fromExample = () => runFit("example", () => air.get("/api/calibration/example"));
  const elapsed = busy ? Math.max(0, (now - started) / 1000) : 0;

  return html`<${PageHeader}
      title="Calibration"
      description=${html`Correct the cost models with measurements.<${InfoTip} text="A fit computes correction factors from measured time and energy (time = a × model + b, energy = g × model) and shows the error before and after. Applying it changes only a study's data." />`}
      meta=${html`<${ScopeNote} scope=${scope} />`}
    />
    <${Card} title="Fit calibration data">
      <div class="grid-2 dd-fit-grid">
        <${Field}>
          <${FileDrop} accept=".json" file=${file} onFile=${fromFile} disabled=${!!busy} icon="file-json" hint="Measurements (.json)" />
        </${Field}>
        <div class="dd-fit-example">
          <div class="row gap-8"><span class="field-label">No measurements?</span><span class="dd-synthetic">SYNTHETIC</span><${InfoTip} text="Fits the engine's worked example, made from its own model with known factors and noise. It shows the method, not a real calibration." /></div>
          <div><${Button} icon="flask-conical" loading=${busy === "example"} disabled=${!!busy} onClick=${fromExample}>Try the example</${Button}></div>
        </div>
      </div>
      ${busy
        ? html`<div class="mt-16"><${Progress} indeterminate label=${`Fitting the correction factors… ${fmtElapsed(elapsed)}`} /></div>`
        : null}
      ${error
        ? html`<${Callout}
            kind="error"
            title="The fit failed"
            class="mt-16"
            actions=${lastRun ? html`<${Button} size="sm" icon="refresh-cw" onClick=${() => lastRun()}>Try again</${Button}>` : null}
          >${errorText(error)}</${Callout}>`
        : null}
    </${Card}>
    ${fit ? html`<${FitResult} key=${started} fit=${fit} data=${data} scope=${scope} onDiscard=${() => { setFit(null); setData(null); setFile(null); }} />` : null}
    <${StatusSection} scope=${scope} />`;
}
