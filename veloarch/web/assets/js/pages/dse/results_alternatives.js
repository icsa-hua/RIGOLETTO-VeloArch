/**
 * Results › Alternatives: the Pareto scatter, every design (server-side filters, sort and paging) and the comparison
 * of two or three designs. Part of the shared results views (results_view.js).
 *
 * Exports
 *   Pareto{d, uc, scenario, sel, onToggle, setSel, go}
 *   PointsTable{d, uc, scenario, sel, onToggle}
 *   Compare{d, uc, scenario, sel, setSel, go}
 */
import { html, useEffect, useMemo, useState } from "../../lib/preact.js";
import { fmtInt, fmtNum, fmtPct, fmtSI, fmtTime, isNum } from "../../lib/format.js";
import { Chart } from "../../lib/charts.js";
import { PointName, pointName } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorPanel,
  Icon,
  IconButton,
  InfoTip,
  Loading,
  Menu,
  Pager,
  SearchInput,
  Segmented,
  Select,
  Table,
  Toggle,
  cx,
} from "../../lib/components.js";
import {
  METRIC_KEYS,
  PATTERN_ORDER,
  PointDiagram,
  Verdict,
  axisLabel,
  dimLabel,
  dimsText,
  fmtMetric,
  gatingLabel,
  humanize,
  isShare,
  metricLabel,
  opLabel,
  patternLabel,
  patternSymbol,
  policyLabel,
  readable,
  stageLabel,
  tierLabel,
  usePartnerWords,
  useAir,
  usePage,
  usePoints,
} from "./results_common.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SELF_UNIT = (k) => isShare(k) || /_mw$/.test(k) || k === "latency_ms" || k === "throughput_margin";
// tick labels carry their unit for power, latency and shares (they span many orders of magnitude); others use the axis name
const tick = (k) => (v) =>
  isShare(k)
    ? fmtPct(v, Math.abs(v) < 0.1 && v !== 0 ? 1 : 0)
    : /_mw$/.test(k)
      ? fmtSI(v / 1000, "W", 3)
      : k === "latency_ms"
        ? fmtTime(v / 1000)
        : k === "throughput_margin"
          ? `${fmtNum(v, 3)}×`
          : fmtNum(v, 3);
const axisTitle = (k, units) => (SELF_UNIT(k) ? metricLabel(k) : axisLabel(k, units));

// ------------------------------------------------------------------------------------------------ Pareto
function MarkerKey() {
  return html`<div class="xr-key" aria-label="How to read the chart">
    <span><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" class="xr-key-front" /></svg>On the Pareto front</span>
    <span><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="3.5" class="xr-key-other" /></svg>Other feasible design</span>
    <span><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="3.8" class="xr-key-hollow" /></svg>Violates a requirement</span>
    <span><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" class="xr-key-sel" /><text x="8" y="11" text-anchor="middle" class="xr-key-num">1</text></svg>Selected (numbered)</span>
  </div>`;
}

export function Pareto({ d, uc, scenario, sel, onToggle, go }) {
  const keys = METRIC_KEYS.filter((k) => d.metric_units && k in d.metric_units);
  const pick = (want, fallback) => (keys.includes(want) ? want : fallback);
  const [x, setX] = useState(pick("area_mm2", keys[0]));
  const [y, setY] = useState(pick("power_mw", keys[1] || keys[0]));
  // infeasible designs can sit orders of magnitude away: start with the feasible ones when there are any
  const [feasOnly, setFeasOnly] = useState(!!(d.counts && d.counts.feasible > 0));
  const [log, setLog] = useState(true);
  const page = usePage(uc, { table: "stored", limit: 2000, brief: 1, feasible: feasOnly ? 1 : "" }, scenario);
  const rows = (page.data && page.data.rows) || [];
  const ok = (v) => isNum(v) && (!log || v > 0);
  const pts = useMemo(() => rows.filter((p) => ok(p.metrics[x]) && ok(p.metrics[y])), [rows, x, y, log]);
  const hidden = rows.length - pts.length;
  const selKey = sel.join(",");

  const option = useMemo(() => {
    const groups = new Map();
    for (const p of pts) {
      if (!groups.has(p.pattern)) groups.set(p.pattern, []);
      groups.get(p.pattern).push(p);
    }
    const order = [...groups.keys()].sort((a, b) => {
      const ia = PATTERN_ORDER.indexOf(a);
      const ib = PATTERN_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    // a logarithmic axis only where the values span more than one order of magnitude
    const span = (k) => {
      const v = pts.map((p) => p.metrics[k]).filter((n) => n > 0);
      return v.length ? Math.max(...v) / Math.min(...v) : 1;
    };
    const logX = log && span(x) > 10;
    const logY = log && span(y) > 10;
    const axis = (k, isLog) => ({
      type: isLog ? "log" : "value",
      name: `${axisTitle(k, d.metric_units)}${isLog ? " · log scale" : ""}`,
      scale: true,
      axisLabel: { formatter: tick(k) },
    });
    return (t) => ({
      grid: { left: 4, right: 24, top: 16 },
      xAxis: axis(x, logX),
      yAxis: axis(y, logY),
      tooltip: {
        trigger: "item",
        formatter: (p) => {
          const v = p.data;
          if (!v || !v.id) return "";
          const state = [patternLabel(v.pattern), v.feasible ? "feasible" : "violates a requirement", v.front ? "on the Pareto front" : null].filter(Boolean).join(" · ");
          return `<div class="ct"><div class="ct-head" style="color:${t.text};font-weight:600">${esc(v.name)}</div>
            <div class="ct-row"><span class="ct-val">${esc(fmtMetric(y, v.value[1], d.metric_units))}</span><span class="ct-name">${esc(metricLabel(y))}</span></div>
            <div class="ct-row"><span class="ct-val">${esc(fmtMetric(x, v.value[0], d.metric_units))}</span><span class="ct-name">${esc(metricLabel(x))}</span></div>
            <div class="ct-row"><span class="ct-name">Rank ${esc(fmtInt(v.rank))} · ${esc(state)}</span></div>
            <div class="ct-row"><span class="ct-name">${v.selected ? "Click to remove from the selection" : "Click to select for comparison"}</span></div></div>`;
        },
      },
      series: order.map((pattern) => {
        const list = [...groups.get(pattern)].sort((a, b) => Number(a.on_front) - Number(b.on_front) + 2 * (Number(sel.includes(a.id)) - Number(sel.includes(b.id))));
        return {
          name: patternLabel(pattern),
          type: "scatter",
          symbol: patternSymbol(pattern),
          itemStyle: { color: t.text2 },
          emphasis: { scale: 1.4 },
          data: list.map((p) => {
            const selected = sel.includes(p.id);
            const c = p.on_front || selected ? t.text : t.text4;
            return {
              id: p.id,
              rank: p.rank,
              pattern: p.pattern,
              name: pointName(p, p.id),
              feasible: p.feasible,
              front: p.on_front,
              selected,
              value: [p.metrics[x], p.metrics[y]],
              symbolSize: selected ? 22 : p.on_front ? 11 : 8,
              itemStyle: selected
                ? { color: t.bg, borderColor: t.text, borderWidth: 2.5, opacity: 1 }
                : p.feasible
                  ? { color: c, borderColor: t.bg, borderWidth: 1.5, opacity: 1 }
                  : { color: t.bg, borderColor: c, borderWidth: 1.5, opacity: 1 },
              label: selected
                ? { show: true, position: "inside", formatter: String(sel.indexOf(p.id) + 1), color: t.text, fontWeight: 700, fontSize: 11 }
                : { show: false },
            };
          }),
        };
      }),
    });
  }, [pts, x, y, log, selKey, d.metric_units]);

  const table = {
    columns: [
      { key: "name", label: "Design", render: (p) => html`<${PointName} n=${p} id=${p.id} inline />` },
      { key: "pattern", label: "Pattern", render: (p) => patternLabel(p.pattern) },
      { key: "feasible", label: "Feasible", render: (p) => (p.feasible ? "Yes" : "No") },
      { key: "front", label: "Pareto front", render: (p) => (p.on_front ? "Yes" : "No") },
      { key: "x", label: axisLabel(x, d.metric_units), align: "right", render: (p) => fmtMetric(x, p.metrics[x], d.metric_units) },
      { key: "y", label: axisLabel(y, d.metric_units), align: "right", render: (p) => fmtMetric(y, p.metrics[y], d.metric_units) },
    ],
    rows: pts,
    rowKey: "id",
  };
  const axisOptions = keys.map((k) => ({ value: k, label: axisLabel(k, d.metric_units) }));
  const total = page.data ? page.data.total : null;
  const objectives = (d.objectives || []).map((o) => metricLabel(o).toLowerCase()).join(", ");

  const about = [
    `The Pareto front, the best of the ranking and the nominal space${isNum(total) && d.counts && d.counts.points > total ? `, out of ${fmtInt(d.counts.points)} explored (All designs lists every one)` : ""}.`,
    hidden > 0 ? `${fmtInt(hidden)} with a zero value cannot be shown on a logarithmic axis.` : null,
    `Shape shows the integration pattern; the Pareto front is over ${objectives || "the objectives"}.`,
    "Click up to three designs to compare them or open their diagrams.",
  ]
    .filter(Boolean)
    .join(" ");

  return html`<div class="stack gap-12">
    <div class="xr-controls">
      <span class="xr-axis">
        <${Select} size="sm" value=${y} onChange=${setY} options=${axisOptions} aria-label="Vertical axis" />
        <span class="muted small">vs</span>
        <${Select} size="sm" value=${x} onChange=${setX} options=${axisOptions} aria-label="Horizontal axis" />
      </span>
      <div class="xr-controls-toggles">
        <${Toggle} checked=${log} onChange=${setLog} label="Log scale" data-tip="Used on an axis whose values span more than one order of magnitude" />
        <${Toggle} checked=${feasOnly} onChange=${setFeasOnly} label="Feasible only" />
      </div>
      <span class="xr-controls-count small muted">${page.data ? html`<span><b class="num">${fmtInt(pts.length)}</b> designs</span><${InfoTip} text=${about} label="About this chart" />` : null}</span>
    </div>
    <${Card} padded=${true}>
      ${page.error
        ? html`<${ErrorPanel} title="The designs could not be loaded" error=${page.error} onRetry=${page.reload} />`
        : page.loading && !page.data
          ? html`<${Loading} label="Loading the designs…" minHeight=${440} />`
          : html`<div class="stack gap-12">
              <${Chart}
                option=${option}
                height=${460}
                table=${table}
                emptyText="No design to show with these settings."
                ariaLabel=${`Scatter of ${pts.length} designs: ${metricLabel(x)} against ${metricLabel(y)}, shape by integration pattern`}
                events=${{ click: (params) => params && params.data && params.data.id && onToggle(params.data.id) }}
              />
              <${MarkerKey} />
            </div>`}
    </${Card}>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ all designs
const PAGE = 100;
const NO_FILTER = { feasible: false, front: false, pattern: "", policy: "", core_op: "", ai_op: "", clock_gating: "", stage: "", dim: "", dim_value: "" };
const EXTRA = ["policy", "core_op", "ai_op", "clock_gating", "stage", "dim"];

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

function facetOptions(values, label, show = (v) => v) {
  return [{ value: "", label }, ...(values || []).map((v) => ({ value: v, label: show(v) }))];
}

export function PointsTable({ d, uc, scenario, sel, onToggle }) {
  const partnerWords = usePartnerWords();
  const [f, setF] = useState(NO_FILTER);
  const [text, setText] = useState("");
  const [sort, setSort] = useState({ key: "rank", dir: "asc" });
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState("key");
  const [more, setMore] = useState(false);
  const [dimCols, setDimCols] = useState([]);
  const search = useDebounced(text.trim(), 300);
  useEffect(() => setPage(1), [search]);
  const fc = d.facets || {};
  const dims = Object.keys(fc.dimensions || {});
  const space = useAir(mode === "config" || f.dim ? "/api/explore/space" : null, scenario, { ttl: 300000 });
  const dimUnit = (k) => {
    const dim = ((space.data && space.data.dimensions) || []).find((x) => x.name === k);
    return dim && dim.unit ? dim.unit : "";
  };
  const dimHead = (k) => (dimUnit(k) ? `${dimLabel(k)} (${dimUnit(k)})` : dimLabel(k));

  const params = {
    ...f,
    text: search,
    sort: sort.key,
    desc: sort.dir === "desc",
    offset: (page - 1) * PAGE,
    limit: PAGE,
  };
  const res = usePage(uc, params, scenario);
  const data = res.data;
  const rows = (data && data.rows) || [];
  const set = (k) => (v) => {
    setF((cur) => ({ ...cur, [k]: v, ...(k === "dim" ? { dim_value: "" } : {}) }));
    setPage(1);
  };
  const extraCount = EXTRA.filter((k) => f[k]).length;
  const anyFilter = Object.entries(f).some(([, v]) => v) || !!text;
  const clear = () => {
    setF(NO_FILTER);
    setText("");
    setPage(1);
  };
  const units = d.metric_units || {};

  const metricCol = (k, extra = {}) => ({
    key: k,
    label: metricLabel(k, true),
    title: `${axisLabel(k, units)}${k === "score" ? ": lower is better" : ""}`,
    align: "right",
    sortable: true,
    sortFirst: "asc",
    render: (p) => fmtMetric(k, p.metrics[k], units),
    ...extra,
  });
  const base = [
    {
      key: "pick",
      label: html`<span class="sr-only">Select</span>`,
      className: "col-check",
      render: (p) => html`<${Checkbox}
        checked=${sel.includes(p.id)}
        onChange=${() => onToggle(p.id)}
        aria-label=${`${sel.includes(p.id) ? "Remove" : "Select"} ${pointName(p, p.id)} for comparison`}
      />`,
    },
    { key: "rank", label: "Rank", align: "right", sortable: true, sortFirst: "asc", width: 72, render: (p) => fmtInt(p.rank) },
    {
      key: "design",
      label: "Design",
      render: (p) => html`<div class="xr-design-cell">
        <${PointName} n=${p} id=${p.id} />
        ${p.on_front ? html`<span class="xr-front" data-tip="On the Pareto front"><${Icon} name="diamond" size=${12} /></span>` : null}
      </div>`,
    },
    {
      key: "feasible",
      label: "Feasible",
      render: (p) =>
        p.feasible
          ? html`<${Verdict} ok okText="Yes" />`
          : html`<span data-tip=${(p.violations || []).map((v) => readable(v)).join("\n") || null}><${Verdict}
              ok=${false}
              badText=${`${fmtInt((p.violations || []).length)} ${(p.violations || []).length === 1 ? "violation" : "violations"}`}
            /></span>`,
    },
  ];
  const metricsCols = [
    { key: "tier", label: "Origin", render: (p) => (tierLabel(p.tier, partnerWords) ? html`<${Badge} size="sm" variant="outline">${tierLabel(p.tier, partnerWords)}</${Badge}>` : null) },
    metricCol("latency_ms"),
    metricCol("rate_load"),
    metricCol("power_mw"),
    metricCol("area_mm2"),
    metricCol("interconnect_load"),
    metricCol("host_core_load"),
    metricCol("score"),
    { key: "trust", label: "Trust", render: (p) => (p.trust_level ? humanize(p.trust_level) : null), muted: true },
  ];
  const keyCols = [metricCol("latency_ms"), metricCol("power_mw"), metricCol("area_mm2")];
  const powerCols = [metricCol("power_leakage_mw"), metricCol("power_work_mw"), metricCol("power_clock_mw")];
  const configCols = [
    { key: "pattern", label: "Pattern", nowrap: true, render: (p) => patternLabel(p.pattern) },
    { key: "policy", label: "Non-AI policy", nowrap: true, render: (p) => policyLabel(p.policy) },
    { key: "core_op", label: "Core", nowrap: true, render: (p) => opLabel(p.core_op) },
    { key: "ai_op", label: "AI engines", nowrap: true, render: (p) => opLabel(p.ai_op) },
    { key: "clock_gating", label: "Clock gating", nowrap: true, render: (p) => gatingLabel(p.clock_gating) },
    { key: "stage", label: "Found in", nowrap: true, render: (p) => stageLabel(p.stage) },
    { key: "dims", label: "Away from nominal", render: (p) => html`<span class="small xr-wrap">${dimsText(p.dimensions) || "Nominal"}</span>` },
    ...dimCols.map((k) => ({ key: `dim:${k}`, label: dimHead(k), render: (p) => (p.dimensions && p.dimensions[k] !== undefined ? String(p.dimensions[k]) : html`<span class="muted">Nominal</span>`) })),
  ];
  const columns = [...base, ...(mode === "key" ? keyCols : mode === "metrics" ? metricsCols : mode === "power" ? powerCols : configCols)];

  const dimValueOptions = f.dim
    ? [
        { value: "", label: "Away from nominal" },
        { value: "nominal", label: "Nominal or not applicable" },
        ...((fc.dimensions || {})[f.dim] || []).map((v) => ({ value: v, label: `${v}${dimUnit(f.dim) ? ` ${dimUnit(f.dim)}` : ""}` })),
      ]
    : null;

  return html`<div class="stack gap-12">
    <div class="xr-filterbar">
      <${SearchInput} value=${text} onChange=${setText} placeholder="Search designs, IP or ids" ariaLabel="Search designs" class="xr-search" />
      <${Checkbox} checked=${f.feasible} onChange=${set("feasible")} label="Feasible" />
      <${Checkbox} checked=${f.front} onChange=${set("front")} label="Pareto front" />
      <${Select} size="sm" value=${f.pattern} onChange=${set("pattern")} options=${facetOptions(fc.pattern, "Any pattern", patternLabel)} aria-label="Integration pattern" />
      <${Button} size="sm" variant=${more || extraCount ? "secondary" : "ghost"} icon="list-filter" aria-expanded=${more ? "true" : "false"} onClick=${() => setMore(!more)}>
        Filters${extraCount ? ` (${extraCount})` : ""}
      </${Button}>
      ${anyFilter ? html`<${Button} size="sm" variant="ghost" icon="x" onClick=${clear}>Clear filters</${Button}>` : null}
    </div>
    ${more
      ? html`<div class="xr-filterbar is-extra">
          <${Select} size="sm" value=${f.policy} onChange=${set("policy")} options=${facetOptions(fc.policy, "Any non-AI policy", policyLabel)} aria-label="Non-AI policy" />
          <${Select} size="sm" value=${f.core_op} onChange=${set("core_op")} options=${facetOptions(fc.core_op, "Any core clock", opLabel)} aria-label="Core operating point" />
          <${Select} size="sm" value=${f.ai_op} onChange=${set("ai_op")} options=${facetOptions(fc.ai_op, "Any AI-engine clock", opLabel)} aria-label="AI-engine operating point" />
          <${Select} size="sm" value=${f.clock_gating} onChange=${set("clock_gating")} options=${facetOptions(fc.clock_gating, "Any clock gating", gatingLabel)} aria-label="Clock gating" />
          <${Select} size="sm" value=${f.stage} onChange=${set("stage")} options=${facetOptions(fc.stage, "Any search stage", stageLabel)} aria-label="Search stage" />
          ${dims.length
            ? html`<${Select} size="sm" value=${f.dim} onChange=${set("dim")} options=${facetOptions(dims, "Any design dimension", dimLabel)} aria-label="Design dimension" />`
            : null}
          ${dimValueOptions ? html`<${Select} size="sm" value=${f.dim_value} onChange=${set("dim_value")} options=${dimValueOptions} aria-label="Value of the design dimension" />` : null}
        </div>`
      : null}
    <div class="xr-tablebar">
      <span class="small muted" role="status">
        ${data
          ? html`<b class="num">${fmtInt(data.total)}</b> matching ${data.total === 1 ? "design" : "designs"}${isNum(data.n_table) && data.n_table !== data.total ? ` of ${fmtInt(data.n_table)}` : ""}`
          : "Loading…"}
        ${sort.key !== "rank" ? ` · sorted by ${metricLabel(sort.key).toLowerCase()}${sort.dir === "desc" ? ", highest first" : ", lowest first"}` : ""}
        ${(fc.ai_op || []).some((v) => String(v).includes("/")) && mode === "config"
          ? html`<${InfoTip} text="“Nominal (mixed)” AI clock: each engine at its own nominal operating point." />`
          : null}
      </span>
      <div class="row gap-8">
        ${mode === "config" && dims.length
          ? html`<${Menu}
              label="Dimension columns"
              icon="columns-3"
              items=${[{ group: "Show a column per design dimension" }, ...dims.map((k) => ({ label: dimLabel(k), checked: dimCols.includes(k), onClick: () => setDimCols(dimCols.includes(k) ? dimCols.filter((x) => x !== k) : [...dimCols, k]) }))]}
            />`
          : null}
        <${Segmented}
          size="sm"
          value=${mode}
          onChange=${setMode}
          ariaLabel="Columns"
          options=${[
            { value: "key", label: "Key", title: "Latency, power and area" },
            { value: "metrics", label: "All metrics" },
            { value: "power", label: "Power" },
            { value: "config", label: "Configuration" },
          ]}
        />
      </div>
    </div>
    ${res.error
      ? html`<${ErrorPanel} title="The designs could not be loaded" error=${res.error} onRetry=${res.reload} />`
      : html`<${Table}
          columns=${columns}
          rows=${rows}
          rowKey="id"
          loading=${res.loading}
          sort=${sort}
          onSort=${(s) => {
            setSort(s);
            setPage(1);
          }}
          rowClass=${(p) => (sel.includes(p.id) ? "is-selected" : null)}
          empty=${anyFilter ? "No design matches these filters." : "No design in this exploration."}
          ariaLabel="All designs"
          class="xr-points"
        />`}
    ${data && data.total > PAGE ? html`<${Pager} page=${page} pageSize=${PAGE} total=${data.total} onPage=${setPage} />` : null}

  </div>`;
}

// ------------------------------------------------------------------------------------------------ compare
function sumBy(lines, k) {
  return lines.reduce((a, l) => a + (isNum(l[k]) ? l[k] : 0), 0);
}

function compareRows(P, d, partnerWords) {
  const units = d.metric_units || {};
  const groups = [];
  const add = (group, label, values, opts = {}) => {
    let g = groups.find((x) => x.title === group);
    if (!g) groups.push((g = { title: group, rows: [] }));
    g.rows.push({ label, values, ...opts });
  };
  add("Overview", "Feasible", P.map((p) => (p.feasible ? "Yes" : `No (${fmtInt((p.violations || []).length)})`)));
  add("Overview", "Rank", P.map((p) => (isNum(p.rank) ? fmtInt(p.rank) : "Not ranked")));
  if (partnerWords || P.some((p) => tierLabel(p.tier, false))) add("Overview", "Origin", P.map((p) => tierLabel(p.tier, partnerWords) || "–"));
  add("Overview", "Integration pattern", P.map((p) => patternLabel(p.pattern)));
  add("Overview", "Non-AI policy", P.map((p) => policyLabel(p.policy)));
  add("Overview", "Design space", P.map((p) => dimsText(p.dimensions) || "Nominal"));
  add("Overview", "Trust", P.map((p) => (p.trust ? `${humanize(p.trust.level)} · ${fmtInt(p.trust.n_parameters)} parameters` : "–")));

  add("Operating points", "Core", P.map((p) => (p.operating_points && p.operating_points.core ? `${opLabel(p.operating_points.core.point)} · ${fmtNum(p.operating_points.core.clock_mhz, 3)} MHz` : "–")));
  add(
    "Operating points",
    "AI engines",
    P.map((p) =>
      p.operating_points && (p.operating_points.ai || []).length
        ? p.operating_points.ai.map((a) => `${opLabel(a.point)} · ${fmtNum(a.clock_mhz, 3)} MHz`).join("; ")
        : "None outside the core",
    ),
  );
  add("Operating points", "AI clock gating", P.map((p) => (p.operating_points && p.operating_points.ai_gating ? gatingLabel(p.operating_points.ai_gating) : "–")));

  const mkeys = METRIC_KEYS.filter((k) => P.some((p) => p.metrics && isNum(p.metrics[k])));
  for (const k of mkeys) add("Metrics", metricLabel(k), P.map((p) => fmtMetric(k, p.metrics[k], units)), { numeric: true });

  const groupsOf = [...new Set(P.flatMap((p) => (p.budget_lines || []).map((l) => l.group)))];
  for (const g of groupsOf) {
    add(
      "Power by budget group",
      humanize(readable(g)),
      P.map((p) => fmtMetric("power_mw", sumBy((p.budget_lines || []).filter((l) => l.group === g), "power_mw"), units)),
      { numeric: true },
    );
  }

  add(
    "Components",
    "AI and numeric engines",
    P.map((p) =>
      (p.engines || [])
        .filter((e) => e.integration !== "host")
        .map((e) => `${e.name || e.card}${e.count > 1 ? ` ×${e.count}` : ""} (${patternLabel(e.integration).toLowerCase()})`)
        .join("; ") || "None",
    ),
  );
  add("Components", "Non-AI hardware", P.map((p) => (p.nonai || []).map((c) => c.name || c.card).join("; ") || "None"));

  const fns = [...new Set(P.flatMap((p) => (p.functions || []).map((f) => f.function)))];
  for (const fn of fns) {
    add(
      "Functions",
      readable(fn),
      P.map((p) => {
        const f = (p.functions || []).find((x) => x.function === fn);
        return f ? humanize(f.realisation) : "–";
      }),
    );
  }
  add("Requirements", "Violations", P.map((p) => ((p.violations || []).length ? (p.violations || []).map((v) => readable(v)).join("; ") : "None")));
  return groups;
}

export function Compare({ d, uc, scenario, sel, setSel, go }) {
  const partnerWords = usePartnerWords();
  const [onlyDiff, setOnlyDiff] = useState(false);
  const s = usePoints(uc, sel.length >= 2 ? sel : [], scenario);
  if (sel.length < 2) {
    const top = (d.recommendations || []).map((r) => r.point_id).slice(0, 3);
    return html`<${EmptyState}
      icon="git-compare"
      title="Pick designs to compare"
      description="Select two or three designs, or:"
      action=${top.length >= 2
        ? html`<${Button} variant="primary" icon="git-compare" onClick=${() => go("compare", top)}>Compare top ${top.length}</${Button}>`
        : html`<${Button} icon="chart-scatter" onClick=${() => go("pareto")}>Open Pareto front</${Button}>`}
    />`;
  }
  if (s.loading && !s.data.length) return html`<${Loading} label="Evaluating the selected designs…" minHeight=${240} />`;
  if (s.error) return html`<${ErrorPanel} title="The designs could not be compared" error=${s.error} onRetry=${s.reload} />`;
  const P = s.data;
  if (!P.length) return null;
  const groups = compareRows(P, d, partnerWords);
  const total = groups.reduce((a, g) => a + g.rows.length, 0);
  const differing = groups.reduce((a, g) => a + g.rows.filter((r) => new Set(r.values).size > 1).length, 0);
  return html`<div class="stack gap-16">
    <div class="xr-tablebar">
      <span class="small muted"><b class="num">${fmtInt(differing)}</b> of ${fmtInt(total)} rows differ</span>
      <${Toggle} checked=${onlyDiff} onChange=${setOnlyDiff} label="Only differences" />
    </div>
    <div class="table-wrap xr-compare">
      <table class="table" aria-label="Comparison of the selected designs">
        <colgroup><col style="width:28px" /><col style="width:220px" />${P.map((p) => html`<col key=${p.id} />`)}</colgroup>
        <thead>
          <tr>
            <th scope="col"><span class="sr-only">Differs</span></th>
            <th scope="col">Aspect</th>
            ${P.map(
              (p, i) => html`<th scope="col" key=${p.id} class="xr-compare-head">
                <div class="xr-compare-name">
                  <span class="xr-compare-num">${i + 1}</span>
                  <${PointName} n=${p} id=${p.id} />
                  <${IconButton} icon="x" size="sm" label=${`Remove ${pointName(p, p.id)} from the comparison`} onClick=${() => setSel(sel.filter((x) => x !== p.id))} />
                </div>
              </th>`,
            )}
          </tr>
        </thead>
        <tbody>
          ${groups.map((g) => {
            const rows = onlyDiff ? g.rows.filter((r) => new Set(r.values).size > 1) : g.rows;
            if (!rows.length) return null;
            return html`<tr class="xr-group" key=${`g-${g.title}`}><th scope="rowgroup" colspan=${2 + P.length}>${g.title}</th></tr>
              ${rows.map((r, i) => {
                const diff = new Set(r.values).size > 1;
                return html`<tr key=${`${g.title}-${i}`} class=${cx(diff && "is-diff")}>
                  <td class="xr-diff-mark">${diff ? html`<span data-tip="Differs between the designs"><${Icon} name="equal-not" size=${14} /></span>` : null}</td>
                  <th scope="row" class="xr-aspect">${r.label}</th>
                  ${r.values.map((v, j) => html`<td key=${j} class=${cx(r.numeric && "xr-num", "xr-wrap")}>${v}</td>`)}
                </tr>`;
              })}`;
          })}
        </tbody>
      </table>
    </div>
    <div class=${cx("xr-compare-diagrams", P.length === 3 && "is-3")}>
      ${P.map(
        (p, i) => html`<${Card} key=${p.id} title=${html`<span class="row gap-8"><span class="xr-compare-num">${i + 1}</span><span class="truncate">${p.name || p.id}</span></span>`} subtitle=${p.variant}>
          <${PointDiagram} svg=${p.svg_narrow || p.svg} title="Block diagram" filename=${`${uc}_${i + 1}.svg`} />
        </${Card}>`,
      )}
    </div>
  </div>`;
}
