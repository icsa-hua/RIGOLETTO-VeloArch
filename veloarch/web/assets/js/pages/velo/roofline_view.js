/**
 * Roofline results of models on hardware (POST /api/evaluate): KPI tiles, the log-log roofline chart, a comparison
 * chart, the result table with both latencies, and CSV/JSON export. Used by study step 2 (one model) and the library
 * Roofline page (several models).
 *
 * Decluttered (spec §10): explanations are InfoTips next to titles, the results table shows 6 columns (the others
 * behind "Columns"), export is one small menu.
 *
 * Exports
 *   useEvaluate(modelIds, archIds)   → useApi result of POST /api/evaluate {results, models, architectures}
 *   HardwarePicker{archs: {presets, custom}, selected: [ids], onChange(ids), min = 1}   (group titles only when
 *                                    there are custom targets; "New architecture" is the caller's button)
 *   RooflineKpis{data}
 *   RooflineChartCard{data, title}   CompareChartCard{data}   ResultsCard{data, title}
 *   HardwareChartCard{data}          one card, one chart: Roofline | Latency | Energy | … (study step 2)
 *   LATENCY_TIP                      the two latencies explained (one sentence each)
 *   LatencyNote                      LATENCY_TIP as an InfoTip (kept for callers of the old callout)
 *   ExportButtons{data, name}        a small "Export" menu: CSV / JSON
 *   MAX_CHART_HW                     at most 4 hardware lines per chart (a selector appears when more are chosen)
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { downloadBlob, useApi, velo } from "../../lib/api.js";
import { Chart, rooflinePoints } from "../../lib/charts.js";
import { DASH, fmtByteRate, fmtEnergy, fmtFlopRate, fmtIntensity, fmtPct, fmtPower, fmtTime, isNum } from "../../lib/format.js";
import { Badge, Button, Callout, Card, Checkbox, ColumnsMenu, EmptyState, Icon, InfoTip, Menu, Segmented, Stat, Table, Toggle, Tooltip, cx, visibleColumns } from "../../lib/components.js";

export const MAX_CHART_HW = 4;
const MAX_CHART_MODELS = 6;

const enc = (a) => a.join(",");

/** Models that share a name get "(2)", "(3)" … so charts, legends and tables can tell them apart. */
function withUniqueNames(data) {
  if (!data || !Array.isArray(data.models)) return data;
  const seen = new Map();
  const names = new Map();
  for (const m of data.models) {
    const n = (seen.get(m.name) || 0) + 1;
    seen.set(m.name, n);
    names.set(m.id, n > 1 ? `${m.name} (${n})` : m.name);
  }
  if ([...seen.values()].every((n) => n === 1)) return data;
  return {
    ...data,
    models: data.models.map((m) => ({ ...m, name: names.get(m.id) })),
    results: (data.results || []).map((r) => ({ ...r, workload: names.get(r.model_id) || r.workload })),
  };
}

export function useEvaluate(modelIds, archIds) {
  const key = `${enc(modelIds)}|${enc(archIds)}`;
  const res = useApi(
    () => velo.post("/api/evaluate", { model_ids: modelIds, architecture_ids: archIds }),
    [key],
    { enabled: modelIds.length > 0 && archIds.length > 0 },
  );
  const data = useMemo(() => withUniqueNames(res.data), [res.data]);
  return { ...res, data };
}

const ms = (v) => (isNum(v) ? fmtTime(v / 1000) : DASH);

export const METRICS = {
  latency: { label: "Latency", get: (r) => r.latency_ms, fmt: ms, lower: true, axis: "Latency per inference" },
  energy: { label: "Energy", get: (r) => r.energy_j, fmt: fmtEnergy, lower: true, axis: "Energy per inference" },
  power: { label: "Avg power", get: (r) => r.avg_power_w, fmt: fmtPower, lower: true, axis: "Average power" },
  throughput: { label: "Throughput", get: (r) => r.throughput_ops, fmt: fmtFlopRate, lower: false, axis: "Throughput" },
  utilization: { label: "Utilisation", get: (r) => r.hw_utilization, fmt: (v) => fmtPct(v), lower: false, axis: "Compute utilisation" },
};
const METRIC_OPTIONS = Object.entries(METRICS).map(([value, m]) => ({ value, label: m.label }));

function splitUnit(text) {
  const s = String(text || DASH);
  const i = s.lastIndexOf(" ");
  return i > 0 ? [s.slice(0, i), s.slice(i + 1)] : [s, ""];
}

const rowKey = (r) => `${r.model_id}|${r.architecture_id}`;

// ------------------------------------------------------------------------------------------------ hardware picker
export function HardwarePicker({ archs, selected, onChange, min = 1 }) {
  const set = new Set(selected);
  const toggle = (id) => {
    if (set.has(id)) {
      if (set.size <= min) return;
      onChange(selected.filter((x) => x !== id));
    } else onChange([...selected, id]);
  };
  const titled = (archs.custom || []).length > 0;
  const group = (title, list) =>
    list.length
      ? html`<div>
          ${titled ? html`<div class="hw-group-title">${title}</div>` : null}
          <div class="hw-options">
            ${list.map((a) => {
              const on = set.has(a.id);
              const last = on && set.size <= min;
              return html`<label key=${a.id} class=${cx("hw-option", on && "is-on")} data-tip=${last ? "Keep at least one target" : a.notes || a.description || null}>
                <input type="checkbox" checked=${on} onChange=${() => toggle(a.id)} aria-label=${a.name} />
                <span class="hw-check" aria-hidden="true">${on ? html`<${Icon} name="check" size=${12} strokeWidth=${2.5} />` : null}</span>
                <span class="hw-text">
                  <span class="hw-name">${a.name}</span>
                  <span class="hw-meta">${fmtFlopRate(a.peak_compute)} · ${fmtByteRate(a.memory_bandwidth)}</span>
                </span>
              </label>`;
            })}
          </div>
        </div>`
      : null;
  return html`<div class="hw-picker">
    ${group("Presets", archs.presets || [])}
    ${group("Custom", archs.custom || [])}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ KPIs
function best(rows, metric) {
  const m = METRICS[metric];
  let pick = null;
  for (const r of rows) {
    const v = m.get(r);
    if (!isNum(v)) continue;
    if (!pick || (m.lower ? v < m.get(pick) : v > m.get(pick))) pick = r;
  }
  return pick;
}

export function RooflineKpis({ data }) {
  const rows = (data && data.results) || [];
  const single = data && data.models && data.models.length === 1;
  const where = (r) => (r ? (single ? `on ${r.architecture}` : `${r.workload} on ${r.architecture}`) : "");
  const tiles = [
    ["Fastest", best(rows, "latency"), "latency"],
    ["Lowest energy", best(rows, "energy"), "energy"],
    ["Best utilisation", best(rows, "utilization"), "utilization"],
  ];
  const lowestPower = best(rows, "power");
  return html`<div class="stat-grid">
    ${tiles.map(([label, r, metric]) => {
      const [value, unit] = r ? splitUnit(METRICS[metric].fmt(METRICS[metric].get(r))) : [DASH, ""];
      return html`<${Stat} key=${label} label=${label} value=${metric === "utilization" && r ? fmtPct(r.hw_utilization) : value} unit=${metric === "utilization" ? "" : unit} hint=${where(r)} />`;
    })}
    ${lowestPower
      ? (() => {
          const [value, unit] = splitUnit(fmtPower(lowestPower.avg_power_w));
          return html`<${Stat} label="Lowest average power" value=${value} unit=${unit} hint=${where(lowestPower)} />`;
        })()
      : null}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ charts
function orderedModels(data) {
  return (data && data.models) || [];
}

function orderedArchs(data) {
  return (data && data.architectures) || [];
}

/** Which hardware the charts show (≤ 4): the first four chosen, changeable when more are chosen. */
function useShownHardware(archs) {
  const ids = archs.map((a) => a.id);
  const [shown, setShown] = useState(() => ids.slice(0, MAX_CHART_HW));
  useEffect(() => {
    setShown((cur) => {
      const kept = cur.filter((id) => ids.includes(id));
      for (const id of ids) {
        if (kept.length >= MAX_CHART_HW) break;
        if (!kept.includes(id)) kept.push(id);
      }
      return kept;
    });
  }, [ids.join(",")]);
  const toggle = (id) =>
    setShown((cur) => {
      if (cur.includes(id)) return cur.length > 1 ? cur.filter((x) => x !== id) : cur;
      const next = [...cur, id];
      return next.length > MAX_CHART_HW ? next.slice(next.length - MAX_CHART_HW) : next;
    });
  return [archs.filter((a) => shown.includes(a.id)), shown, toggle];
}

function ShownHardware({ archs, shown, onToggle }) {
  if (archs.length <= MAX_CHART_HW) return null;
  return html`<div class="roof-chart-tools" role="group" aria-label="Hardware shown in the chart">
    <span class="roof-note">Shown (up to ${MAX_CHART_HW}):</span>
    ${archs.map((a) => html`<${Checkbox} key=${a.id} checked=${shown.includes(a.id)} onChange=${() => onToggle(a.id)} label=${a.name} />`)}
  </div>`;
}

const pow10Floor = (v) => 10 ** Math.floor(Math.log10(v));
const pow10Ceil = (v) => 10 ** Math.ceil(Math.log10(v));

function rooflineOption(rows, archs, models) {
  return (t) => {
    const ais = models.map((m) => m.arithmetic_intensity).filter((v) => isNum(v) && v > 0);
    const ridges = archs.map((a) => a.ridge_point).filter((v) => isNum(v) && v > 0);
    const xs = [...ais, ...ridges];
    const xMin = pow10Floor(Math.min(...xs) / 3);
    const xMax = pow10Ceil(Math.max(...xs) * 3);
    const lows = [
      ...archs.map((a) => Math.min(a.peak_compute, a.memory_bandwidth * xMin)),
      ...rows.map((r) => r.attainable_ops).filter((v) => isNum(v) && v > 0),
    ];
    const yMin = pow10Floor(Math.min(...lows) / 1.5);
    const yMax = pow10Ceil(Math.max(...archs.map((a) => a.peak_compute)) * 1.6);
    const byKey = new Map(rows.map((r) => [rowKey(r), r]));
    const longest = Math.max(...archs.map((a) => a.name.length), 4);
    return {
      grid: { right: Math.min(168, 20 + longest * 6.6), top: 16 },
      xAxis: { type: "log", name: "Arithmetic intensity (FLOP/B, log scale)", min: xMin, max: xMax, valueFormatter: fmtIntensity },
      yAxis: { type: "log", name: "Attainable performance (FLOP/s, log scale)", min: yMin, max: yMax, valueFormatter: fmtFlopRate },
      legend: { data: [...archs.map((a) => a.name), ...models.map((m) => m.name)] },
      series: [
        ...archs.map((a, i) => ({
          type: "line",
          name: a.name,
          identity: i,
          showSymbol: false,
          silent: true,
          data: rooflinePoints(a.peak_compute, a.memory_bandwidth, xMin, xMax),
          endLabel: { show: true, formatter: a.name, distance: 6 },
          labelLayout: { moveOverlap: "shiftY" },
          tooltip: { show: false },
          z: 1,
        })),
        ...models.map((m, mi) => ({
          type: "scatter",
          name: m.name,
          symbol: t.symbols[mi % t.symbols.length],
          symbolSize: 12,
          itemStyle: { color: t.text, borderColor: t.bg, borderWidth: 2 },
          data: archs
            .map((a, ai) => {
              const r = byKey.get(`${m.id}|${a.id}`);
              if (!r || !isNum(m.arithmetic_intensity) || !(r.attainable_ops > 0)) return null;
              return { name: `${m.name} on ${a.name}`, value: [m.arithmetic_intensity, r.attainable_ops], itemStyle: { color: t.steps[ai % t.steps.length] } };
            })
            .filter(Boolean),
          z: 3,
        })),
      ],
    };
  };
}

function RooflineChart({ data }) {
  const archs = orderedArchs(data);
  const allModels = orderedModels(data);
  const models = allModels.slice(0, MAX_CHART_MODELS);
  const [shownArchs, shown, toggle] = useShownHardware(archs);
  const rows = (data && data.results) || [];
  const option = useMemo(() => (shownArchs.length && models.length ? rooflineOption(rows, shownArchs, models) : null), [data, shown.join(",")]);
  const table = useMemo(
    () => ({
      columns: [
        ...(allModels.length > 1 ? [{ key: "workload", label: "Model" }] : []),
        { key: "architecture", label: "Hardware" },
        { key: "arithmetic_intensity", label: "Intensity", align: "right", render: (r) => fmtIntensity(r.arithmetic_intensity) },
        { key: "ridge_point", label: "Ridge point", align: "right", render: (r) => fmtIntensity(r.ridge_point) },
        { key: "attainable_ops", label: "Attainable", align: "right", render: (r) => fmtFlopRate(r.attainable_ops) },
        { key: "peak_compute", label: "Peak", align: "right", render: (r) => fmtFlopRate(r.peak_compute) },
        { key: "bottleneck", label: "Bound by", render: (r) => html`<${Bound} r=${r} />` },
      ],
      rows: rows.filter((r) => shown.includes(r.architecture_id)),
      rowKey,
    }),
    [data, shown.join(",")],
  );
  return html`<div class="stack gap-12">
    <${ShownHardware} archs=${archs} shown=${shown} onToggle=${toggle} />
    ${option
      ? html`<${Chart} option=${option} table=${table} height=${300} ariaLabel="Roofline: attainable performance over arithmetic intensity, one line per hardware target" />`
      : html`<${EmptyState} compact bare icon="chart-spline" title="Nothing to draw" />`}
    ${allModels.length > MAX_CHART_MODELS ? html`<p class="roof-note">First ${MAX_CHART_MODELS} models shown; the table lists all.</p>` : null}
  </div>`;
}

function rooflineTip(data) {
  const models = orderedModels(data);
  return models.length === 1
    ? `${models[0].name} at ${fmtIntensity(models[0].arithmetic_intensity)}: each point is the performance it can reach on that hardware. Left of a ridge = memory-bound, right = compute-bound.`
    : "Each line is a hardware target; each marker shape is a model. Left of a ridge = memory-bound, right = compute-bound.";
}

export function RooflineChartCard({ data, title = "Roofline" }) {
  return html`<${Card} title=${html`${title}<${InfoTip} text=${rooflineTip(data)} />`}>
    <${RooflineChart} data=${data} />
  </${Card}>`;
}

function compareOption(rows, archs, models, metric, log) {
  const m = METRICS[metric];
  const byKey = new Map(rows.map((r) => [rowKey(r), r]));
  const axis = { type: log ? "log" : "value", splitNumber: 4, valueFormatter: m.fmt, axisLabel: { formatter: (v) => m.fmt(v), hideOverlap: true } };
  if (models.length === 1) {
    const model = models[0];
    const values = archs.map((a) => {
      const r = byKey.get(`${model.id}|${a.id}`);
      return r ? m.get(r) : null;
    });
    const finite = values.filter(isNum);
    const bestValue = finite.length ? (m.lower ? Math.min(...finite) : Math.max(...finite)) : null;
    return (t) => ({
      grid: { right: 88 },
      xAxis: axis,
      yAxis: { type: "category", inverse: true, data: archs.map((a) => a.name) },
      series: [
        {
          type: "bar",
          name: m.label,
          color: t.text4,
          data: values.map((v) => ({ value: isNum(v) && (!log || v > 0) ? v : null, itemStyle: { color: v === bestValue ? t.text : t.text4, borderRadius: [0, 4, 4, 0] } })),
          barMaxWidth: 22,
          label: { show: true, position: "right", formatter: (p) => m.fmt(p.value), color: t.text2, fontSize: 11 },
        },
      ],
    });
  }
  return {
    grid: { right: 24 },
    xAxis: axis,
    yAxis: { type: "category", inverse: true, data: models.map((mm) => mm.name) },
    series: archs.map((a, i) => ({
      type: "bar",
      name: a.name,
      identity: i,
      data: models.map((mm) => {
        const r = byKey.get(`${mm.id}|${a.id}`);
        const v = r ? m.get(r) : null;
        return isNum(v) && (!log || v > 0) ? v : null;
      }),
    })),
  };
}

function CompareChart({ data, metric: fixedMetric }) {
  const [ownMetric, setMetric] = useState("latency");
  const metric = fixedMetric || ownMetric;
  const [log, setLog] = useState(false);
  const archs = orderedArchs(data);
  const models = orderedModels(data).slice(0, 12);
  const single = models.length === 1;
  const [shownArchs, shown, toggle] = useShownHardware(archs);
  const chartArchs = single ? archs : shownArchs;
  const rows = (data && data.results) || [];
  const m = METRICS[metric];
  const option = useMemo(() => compareOption(rows, chartArchs, models, metric, log), [data, metric, log, shown.join(",")]);
  const table = useMemo(
    () => ({
      columns: [
        ...(single ? [] : [{ key: "workload", label: "Model" }]),
        { key: "architecture", label: "Hardware" },
        { key: "value", label: m.label, align: "right", render: (r) => m.fmt(m.get(r)) },
      ],
      rows: rows.filter((r) => single || shown.includes(r.architecture_id)),
      rowKey,
    }),
    [data, metric, shown.join(",")],
  );
  const height = single ? Math.max(160, chartArchs.length * 44 + 48) : Math.max(200, models.length * (chartArchs.length * 16 + 28) + 60);
  return html`<div class="stack gap-12">
    <div class="roof-chart-tools">
      ${fixedMetric ? null : html`<${Segmented} size="sm" value=${metric} onChange=${setMetric} options=${METRIC_OPTIONS} ariaLabel="Metric" />`}
      <${Toggle} checked=${log} onChange=${setLog} label="Log scale" />
    </div>
    ${single ? null : html`<${ShownHardware} archs=${archs} shown=${shown} onToggle=${toggle} />`}
    <${Chart} option=${option} table=${table} height=${height} ariaLabel=${`${m.axis} of each model on each hardware target`} />
  </div>`;
}

const compareTip = (single) =>
  `${single ? "The model on each target; the best is in black." : "Each model on each hardware target."} Lower is better for latency, energy and power; higher for throughput and utilisation.`;

export function CompareChartCard({ data }) {
  const single = orderedModels(data).length === 1;
  return html`<${Card} title=${html`Comparison<${InfoTip} text=${compareTip(single)} />`}>
    <${CompareChart} data=${data} />
  </${Card}>`;
}

const CHART_VIEWS = [{ value: "roofline", label: "Roofline" }, ...METRIC_OPTIONS];

/** One chart for study step 2: the roofline, or one metric per target. */
export function HardwareChartCard({ data }) {
  const [view, setView] = useState("roofline");
  const single = orderedModels(data).length === 1;
  return html`<${Card}
    class="hw-chart-card"
    title=${html`${view === "roofline" ? "Roofline" : METRICS[view].axis}<${InfoTip} text=${view === "roofline" ? rooflineTip(data) : compareTip(single)} />`}
    actions=${html`<${Segmented} size="sm" value=${view} onChange=${setView} options=${CHART_VIEWS} ariaLabel="Chart" />`}
  >
    ${view === "roofline" ? html`<${RooflineChart} data=${data} />` : html`<${CompareChart} key=${view} data=${data} metric=${view} />`}
  </${Card}>`;
}

// ------------------------------------------------------------------------------------------------ table
function Bound({ r }) {
  if (r.bottleneck === "compute") return html`<span class="roof-bound"><${Icon} name="cpu" size=${14} />Compute</span>`;
  if (r.bottleneck === "memory") return html`<span class="roof-bound"><${Icon} name="memory-stick" size=${14} />Memory</span>`;
  return html`<span class="dash">${DASH}</span>`;
}

function BestMark({ on, text }) {
  if (!on) return text;
  return html`<span class="roof-best">${text}<${Tooltip} text="Best for this model"><${Icon} name="check" size=${13} /></${Tooltip}></span>`;
}

export const LATENCY_TIP =
  "Two latencies. Ideal: the whole model on the roofline, computation and memory traffic perfectly overlapped (a lower bound). Layer by layer: each layer bounded on its own, run one after another without fusion (closer to a simple accelerator). Models entered by hand have only the ideal one.";

export function LatencyNote() {
  return html`<${InfoTip} text=${LATENCY_TIP} label="Two latency estimates" />`;
}

// the six columns shown by default (spec §10.7); the rest are behind "Columns"
const DEFAULT_RESULT_COLUMNS = ["workload", "architecture", "latency_ms", "latency_layerwise_ms", "energy_j", "avg_power_w", "bottleneck"];

export function ResultsCard({ data, title = "Results", actions }) {
  const rows = (data && data.results) || [];
  const models = orderedModels(data);
  const single = models.length === 1;
  const [shown, setShown] = useState(() => (single ? DEFAULT_RESULT_COLUMNS : DEFAULT_RESULT_COLUMNS.filter((k) => k !== "avg_power_w")));
  const bestOf = useMemo(() => {
    const out = {};
    for (const metric of ["latency", "energy"]) {
      const m = METRICS[metric];
      const by = {};
      for (const r of rows) {
        const v = m.get(r);
        if (!isNum(v)) continue;
        if (!(r.model_id in by) || (m.lower ? v < by[r.model_id] : v > by[r.model_id])) by[r.model_id] = v;
      }
      out[metric] = by;
    }
    return out;
  }, [data]);
  const partial = rows.some((r) => r.partial_analysis);
  const columns = [
    ...(single
      ? []
      : [{
          key: "workload",
          label: "Model",
          sortable: true,
          className: "cell-strong",
          render: (r) => html`${r.workload}${r.partial_analysis ? html` <${Badge} size="sm" variant="outline" title="Partial analysis: the totals are incomplete">Partial</${Badge}>` : null}`,
        }]),
    { key: "architecture", label: "Hardware", sortable: true, nowrap: true, className: single ? "cell-strong" : null },
    { key: "latency_ms", label: "Latency (ideal)", align: "right", sortable: true, title: "Whole model on the roofline, compute and memory overlapped", render: (r) => html`<${BestMark} on=${isNum(r.latency_ms) && r.latency_ms === bestOf.latency[r.model_id] && rows.length > 1} text=${ms(r.latency_ms)} />` },
    { key: "latency_layerwise_ms", label: "Latency (layers)", align: "right", sortable: true, title: "Each layer bounded on its own, no fusion", render: (r) => ms(r.latency_layerwise_ms) },
    { key: "energy_j", label: "Energy", align: "right", sortable: true, render: (r) => html`<${BestMark} on=${isNum(r.energy_j) && r.energy_j === bestOf.energy[r.model_id] && rows.length > 1} text=${fmtEnergy(r.energy_j)} />` },
    { key: "avg_power_w", label: "Avg power", align: "right", sortable: true, render: (r) => fmtPower(r.avg_power_w) },
    { key: "throughput_ops", label: "Throughput", align: "right", sortable: true, sortFirst: "desc", render: (r) => fmtFlopRate(r.throughput_ops) },
    { key: "hw_utilization", label: "Utilisation", align: "right", sortable: true, sortFirst: "desc", title: "Share of the peak compute the model reaches", render: (r) => fmtPct(r.hw_utilization) },
    { key: "bottleneck", label: "Bound by", sortable: true, render: (r) => html`<${Bound} r=${r} />` },
    { key: "arithmetic_intensity", label: "Intensity", align: "right", sortable: true, render: (r) => fmtIntensity(r.arithmetic_intensity) },
    { key: "ridge_point", label: "Ridge point", align: "right", sortable: true, title: "Intensity at which the hardware stops being memory-bound", render: (r) => fmtIntensity(r.ridge_point) },
    { key: "compute_time_ms", label: "Compute time", align: "right", sortable: true, render: (r) => ms(r.compute_time_ms) },
    { key: "memory_time_ms", label: "Memory time", align: "right", sortable: true, render: (r) => ms(r.memory_time_ms) },
  ];
  const fixed = single ? ["architecture"] : ["workload", "architecture"];
  return html`<${Card}
    title=${html`${title}<${InfoTip} text=${`${LATENCY_TIP} Sort by any column.`} />`}
    actions=${html`${actions || null}<${ColumnsMenu} columns=${columns} shown=${shown} onChange=${setShown} fixed=${fixed} />`}
    padded=${false}
  >
    <div class="stack gap-0">
      <${Table} columns=${visibleColumns(columns, shown, fixed)} rows=${rows} rowKey=${rowKey} dense stickyHeader maxHeight=${520} ariaLabel="Roofline results" empty="No results." />
    </div>
  </${Card}>
  ${partial ? html`<${Callout} kind="warning" title="Partial analyses: some results are lower bounds." />` : null}`;
}

// ------------------------------------------------------------------------------------------------ export
function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_FIELDS = [
  "workload", "model_id", "task_type", "architecture", "architecture_id", "latency_ms", "latency_layerwise_ms",
  "compute_time_ms", "memory_time_ms", "energy_mj", "avg_power_w", "throughput_ops", "hw_utilization", "bottleneck",
  "arithmetic_intensity", "ridge_point", "attainable_ops", "peak_compute", "ops", "memory_bytes", "partial_analysis",
];

export function ExportButtons({ data, name = "roofline" }) {
  const rows = (data && data.results) || [];
  const csv = () => {
    const lines = [CSV_FIELDS.join(","), ...rows.map((r) => CSV_FIELDS.map((f) => csvCell(r[f])).join(","))];
    downloadBlob(lines.join("\n") + "\n", `${name}.csv`, "text/csv");
  };
  const json = () => downloadBlob(JSON.stringify(data, null, 2), `${name}.json`, "application/json");
  return html`<${Menu}
    label="Export"
    title="Export"
    items=${[
      { label: "CSV (results table)", icon: "file-spreadsheet", onClick: csv, disabled: !rows.length },
      { label: "JSON (everything)", icon: "file-json", onClick: json, disabled: !rows.length },
    ]}
    trigger=${(props) => html`<${Button} variant="ghost" icon="download" iconRight="chevron-down" disabled=${!rows.length} ...${props}>Export</${Button}>`}
  />`;
}
