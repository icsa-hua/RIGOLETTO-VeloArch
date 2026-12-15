// Library › Design space: what the exploration engine searches (read-only): the dimensions of the candidate
// architectures with their values and nominal settings, the operating points, clock gating, batch, the search profile
// and method, and per use case what the last exploration in this data scope actually searched. Route: #/library/space.
import { html, useState } from "../../lib/preact.js";
import { DASH, fmtInt, fmtNum, isNum, plural } from "../../lib/format.js";
import { useApp } from "../../lib/store.js";
import { useAirData } from "../../lib/airchitec.js";
import {
  Badge,
  Button,
  Card,
  ColumnsMenu,
  Details,
  EmptyState,
  ErrorPanel,
  Icon,
  KeyValue,
  Loading,
  PageHeader,
  Section,
  Stat,
  Table,
  InfoTip,
  visibleColumns,
} from "../../lib/components.js";
import { LIB, ScopeNote, engineText, fmtExact, useScope, useShownColumns, useUseCases } from "./data_common.js";

const PROFILE_WORDS = { full: "Full", test: "Quick", nominal: "Nominal" };
const profileName = (p) => PROFILE_WORDS[p] || (p ? p.charAt(0).toUpperCase() + p.slice(1) : DASH);
const DIM_WORDS = {
  l2: "Shared L2 memory",
  offchip_bandwidth: "Off-chip bandwidth",
  pe_array: "Processing-element array",
  vlen: "Vector length",
  dma_channels: "DMA channels",
  interface: "Interconnect interface",
};
const dimName = (n) => DIM_WORDS[n] || String(n || "").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const unitOf = (u) => (u && u !== "1" ? u : "");
const sentence = (t) => {
  const s = engineText(String(t || "")).trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
};

function sortValues(values) {
  return [...(values || [])].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b))));
}

function Values({ dim, profile }) {
  if (!Array.isArray(dim.values)) {
    return html`<span>${sentence(dim.values)}${unitOf(dim.unit) ? html` <span class="muted">(${dim.unit})</span>` : null}</span>`;
  }
  const inProfile = new Set((dim.profile_values || []).map(String));
  const unit = unitOf(dim.unit);
  return html`<div class="dd-values">
    ${dim.values.map((v) => html`<${Badge}
      key=${String(v)}
      variant="outline"
      size="sm"
      class=${inProfile.has(String(v)) ? "is-profile" : ""}
      title=${inProfile.has(String(v)) ? `Searched by the ${profileName(profile)} profile` : undefined}
    >${typeof v === "number" ? fmtExact(v) : String(v).replace(/_/g, " ")}${unit ? ` ${unit}` : ""}</${Badge}>`)}
  </div>`;
}

function Applies({ applies }) {
  if (!applies) return html`<span class="dash">${DASH}</span>`;
  const parts = [];
  if (applies.cards) {
    parts.push(html`<span>Cards ${applies.cards.map((c, i) => html`${i ? ", " : ""}<a href=${LIB.card(c)}>${c}</a>`)}</span>`);
  }
  if (applies.templates) parts.push(html`<span>Templates ${applies.templates.join(", ")}</span>`);
  if (applies.card_type) parts.push(html`<span>Every ${applies.card_type} card, with its own size options</span>`);
  if (applies.patterns) parts.push(html`<span>When ${applies.patterns.map((p) => p.replace(/_/g, " ")).join(" or ")}</span>`);
  if (applies.platform) parts.push(html`<span>Platform: <span class="mono small">${applies.platform}</span></span>`);
  return html`<div class="stack gap-4">${parts}</div>`;
}

const dimColumns = (profile) => [
  { key: "name", label: "Dimension", render: (d) => html`<span class="dd-field-label-main" data-tip=${d.code ? `Id suffix ${d.code}` : undefined}>${dimName(d.name)}</span>` },
  { key: "values", label: "Values searched", render: (d) => html`<${Values} dim=${d} profile=${profile} />` },
  { key: "nominal", label: "Nominal", render: (d) => html`<span data-tip=${d.nominal_where ? `Where: ${engineText(String(d.nominal_where))}` : undefined}>${sentence(d.nominal)}</span>` },
  { key: "applies", label: "Applies to", render: (d) => html`<${Applies} applies=${d.applies} />` },
  { key: "source", label: "Source", render: (d) => html`<span class="muted">${d.i6 ? sentence(d.i6) : "The card's own size options"}</span>` },
];

// ------------------------------------------------------------------------------------------------ runs
function stageText(st, k) {
  if (!st) return null;
  if (k === 1) return { main: `${fmtInt(st.candidates)} evaluated`, sub: isNum(st.factorial) ? `of ${fmtInt(st.factorial)} in the grid` : null };
  if (k === 2) return { main: `${fmtInt(st.candidates)} screened`, sub: null };
  if (k === 3) {
    const how =
      st.seed !== undefined && st.seed !== null && isNum(st.drawn)
        ? `sample of ${fmtInt(st.drawn)} from ${fmtInt(st.factorial)}`
        : isNum(st.factorial)
          ? `full factorial of ${fmtInt(st.factorial)}`
          : st.name || null;
    const extra = st.refined ? `, ${fmtInt(st.refined)} from the local search` : "";
    return { main: `${fmtInt(st.candidates)} candidates`, sub: how ? `${how}${extra}` : extra.replace(/^, /, "") || null };
  }
  const ops = (st.operating_points || []).length;
  const gating = (st.clock_gating || []).length;
  return {
    main: `${fmtInt(st.candidates)} new`,
    sub: isNum(st.structural_candidates) ? `${fmtInt(st.structural_candidates)} structures × ${fmtInt(ops * ops)} points × ${fmtInt(gating)} gating` : null,
  };
}

function Stage({ st, k }) {
  const t = stageText(st, k);
  if (!t) return html`<span class="dash">${DASH}</span>`;
  return html`<div class="dd-stage">${t.main}${t.sub ? html`<small>${t.sub}</small>` : null}</div>`;
}

function RunDetails({ run, ucName, names }) {
  const ds = run.design_space || {};
  const dims = ds.dimensions || [];
  return html`<${Details} summary=${`Dimensions searched for ${ucName(run.uc)}`}>
      <${Table}
        dense
        rowKey="name"
        rows=${dims}
        columns=${[
          { key: "name", label: "Dimension", render: (x) => dimName(x.name) },
          {
            key: "status",
            label: "Status",
            render: (x) => {
              const note = x.note ? sentence(x.note) : x.largest_at ? `At ${x.largest_at}` : undefined;
              return x.status === "kept"
                ? html`<span class="status" data-tip=${note}><${Icon} name="circle-check" size=${14} />Kept</span>`
                : x.status === "pruned"
                  ? html`<span class="status status-muted" data-tip=${note}><${Icon} name="circle-minus" size=${14} />Fixed at nominal</span>`
                  : x.status;
            },
          },
          { key: "values", label: "Values searched", render: (x) => sortValues(x.values).map((v) => (typeof v === "number" ? fmtExact(v) : String(v).replace(/_/g, " "))).join(", ") || null },
          { key: "effect", label: "Largest effect", align: "right", render: (x) => x.effect_text || null },
          { key: "objective", label: "On", render: (x) => (x.objective ? names[x.objective] || x.objective : null) },
          { key: "verdict_changes", label: "Verdicts changed", align: "right", render: (x) => (isNum(x.verdict_changes) ? fmtInt(x.verdict_changes) : null) },
        ]}
        empty="No dimensions recorded."
        ariaLabel=${`Dimensions searched for ${ucName(run.uc)}`}
      />
  </${Details}>`;
}

// ------------------------------------------------------------------------------------------------ page
export default function DesignSpacePage() {
  const scope = useScope();
  const { settings } = useApp();
  const { data, error, loading, reload } = useAirData("/api/explore/space");
  const ucs = useUseCases();
  const [dimCols, setDimCols] = useShownColumns("space-dims", ["values", "nominal", "applies"]);
  const [runCols, setRunCols] = useShownColumns("space-runs", ["profile", "s1", "s2", "points", "front"]);

  const header = html`<${PageHeader}
    title="Design space"
    description="What every exploration searches (read-only)."
    meta=${html`<${ScopeNote} scope=${scope} />`}
    actions=${html`<${Button} icon="settings" href=${LIB.settings()}>Change profile</${Button}>`}
  />`;
  if (error && !data) return html`${header}<${ErrorPanel} title="The design space could not be loaded" error=${error} onRetry=${reload} />`;
  if (!data) return html`${header}<${Loading} label="Loading the design space…" />`;

  const d = data;
  const pr = d.profile_record || {};
  const dims = d.dimensions || [];
  const ops = d.operating_points || {};
  const cg = d.clock_gating || {};
  const bs = d.batch_scenario || {};
  const runs = d.runs || [];
  const withRun = runs.filter((r) => r.run && r.design_space);
  const explored = runs.filter((r) => r.run);
  const unexplored = runs.filter((r) => !r.run);
  const names = d.objective_names || {};
  const ucName = (id) => ucs.name(id);
  const sized = dims.filter((x) => Array.isArray(x.values));
  const variants = sized.reduce((n, x) => n * Math.max(1, x.values.length), 1);
  const runColumns = runColumnsFor(ucName);

  return html`${header}
    <${Loading} loading=${loading}>
      <div class="stat-grid dd-stats-4 mb-24">
        <${Stat} label="Search profile" value=${profileName(d.profile)} icon="sliders-horizontal" title=${settings && settings.dse_profile ? "Set in Settings" : undefined} />
        <${Stat} label="Dimensions" value=${fmtInt(dims.length)} icon="layers" title=${`${fmtInt(sized.length)} with fixed values`} />
        <${Stat} label="Operating points" value=${fmtInt((ops.values || []).length)} icon="gauge" title=${ops.nominal ? `Nominal: ${ops.nominal}` : undefined} />
        <${Stat} label="Use cases explored" value=${`${fmtInt(withRun.length)} of ${fmtInt(runs.length)}`} icon="target" />
      </div>

      <${Section}
        title=${html`Dimensions<${InfoTip} text=${`What can vary between candidate architectures; outlined values are searched by the active profile. ${variants > 1 ? `The fixed values alone give ${fmtInt(variants)} combinations.` : ""}`} />`}
        actions=${html`<${ColumnsMenu} columns=${dimColumns(d.profile)} shown=${dimCols} onChange=${setDimCols} fixed=${["name"]} />`}
      >
        <${Table} columns=${visibleColumns(dimColumns(d.profile), dimCols, ["name"])} rows=${dims} rowKey="name" ariaLabel="Design-space dimensions" />
      </${Section}>

      <${Section}
        title="Last explorations"
        actions=${explored.length ? html`<${ColumnsMenu} columns=${runColumns} shown=${runCols} onChange=${setRunCols} fixed=${["uc"]} />` : null}
      >
        ${explored.length
          ? html`<${Table} rowKey="uc" rows=${explored} columns=${visibleColumns(runColumns, runCols, ["uc"])} ariaLabel="Search stages per use case" />`
          : html`<${EmptyState} compact icon="chart-scatter" title="No exploration yet" />`}
        ${unexplored.length && explored.length
          ? html`<p class="dd-note mt-12">Not explored yet: ${unexplored.map((r) => ucName(r.uc)).join(", ")}.</p>`
          : null}
      </${Section}>

      <div class="dd-more mt-24">
        <${Details} summary="Search method" meta=${`${profileName(d.profile)} profile`}>
          <div class="stack gap-12">
            <p class="small">${sentence(pr.description)}.</p>
            <p class="dd-note">${sentence(d.method)}</p>
            <${KeyValue}
              dense
              items=${Object.entries(d.profiles || {}).map(([k, v]) => [
                html`<span class="row gap-6">${profileName(k)}${k === d.profile ? html`<${Badge} size="sm" variant="solid">Active</${Badge}>` : null}</span>`,
                sentence(v),
              ])}
            />
          </div>
        </${Details}>
        <${Details} summary="Operating points, clock gating and batch">
        <div class="grid-2">
          <${Card} title="Operating points" subtitle=${ops.i6 ? sentence(ops.i6) : null} padded=${false}>
            <${Table}
              dense
              rowKey="name"
              rows=${ops.values || []}
              columns=${[
                {
                  key: "name",
                  label: "Point",
                  render: (o) => html`<span class="row gap-6">${o.name}${o.name === ops.nominal ? html`<${Badge} size="sm" variant="outline">Nominal</${Badge}>` : o.name === ops.nominal_generic ? html`<${Badge} size="sm" variant="subtle">Generic nominal</${Badge}>` : null}</span>`,
                },
                { key: "voltage_v", label: "Voltage", align: "right", render: (o) => `${fmtNum(o.voltage_v)} V` },
                { key: "frequency_ghz", label: "Frequency", align: "right", render: (o) => `${fmtNum(o.frequency_ghz)} GHz` },
              ]}
              ariaLabel="Operating points"
            />
            <p class="dd-note dd-card-note">
              Used as ratios to each unit's own nominal point: a stated clock (host cores, partner cards) is the top point,
              ${ops.nominal ? html` <b>${ops.nominal}</b>` : null}; a generic template's assumed clock is
              ${ops.nominal_generic ? html` <b>${ops.nominal_generic}</b>` : " the generic nominal"}. The AI engines and the core domain each have one.
            </p>
          </${Card}>
          <${Card} title="Clock gating and batch">
            <${KeyValue}
              items=${[
                ["Clock gating", (cg.values || []).length ? (cg.values || []).map((g) => (g === "pe" ? "per lane or processing element" : g === "unit" ? "per unit" : g)).join(", ") : null],
                ["Host cores", "Gated per unit only"],
                ["Gating source", cg.i6 ? sentence(cg.i6) : null],
                ["Batch", isNum(bs.batch) ? `Stays a workload property; a batch-${fmtInt(bs.batch)} figure is reported for the best design and the front, outside the ranking.` : null],
                ["Batch source", bs.i6 ? sentence(bs.i6) : null],
              ]}
            />
          </${Card}>
        </div>
        </${Details}>
        ${withRun.map((r) => html`<${RunDetails} key=${r.uc} run=${r} ucName=${ucName} names=${names} />`)}
      </div>
    </${Loading}>`;
}

function runColumnsFor(ucName) {
  return [
                { key: "uc", label: "Use case", width: 200, render: (r) => html`<a href=${LIB.explorations(r.uc)}>${ucName(r.uc)}</a>` },
                {
                  key: "profile",
                  label: "Profile",
                  render: (r) =>
                    !r.design_space ? html`<span class="muted">An older exploration: run it again for details</span>` : profileName(r.design_space.profile && r.design_space.profile.name),
                },
                { key: "s1", label: "Stage 1: grid", render: (r) => (r.design_space ? html`<${Stage} st=${(r.design_space.stages || []).find((x) => x.stage === 1)} k=${1} />` : null) },
                {
                  key: "s2",
                  label: "Stage 2: screen",
                  render: (r) => {
                    if (!r.design_space) return null;
                    const pruned = (r.design_space.dimensions || []).filter((x) => x.status === "pruned").map((x) => dimName(x.name));
                    return html`<div class="dd-stage" data-tip=${pruned.length ? `Fixed at nominal: ${pruned.join(", ")}` : undefined}>${stageText((r.design_space.stages || []).find((x) => x.stage === 2), 2)?.main || DASH}${pruned.length ? html`<small>${plural(pruned.length, "dimension")} fixed</small>` : null}</div>`;
                  },
                },
                { key: "s3", label: "Stage 3: search", render: (r) => (r.design_space ? html`<${Stage} st=${(r.design_space.stages || []).find((x) => x.stage === 3)} k=${3} />` : null) },
                { key: "s4", label: "Stage 4: operating points", render: (r) => (r.design_space ? html`<${Stage} st=${(r.design_space.stages || []).find((x) => x.stage === 4)} k=${4} />` : null) },
                { key: "points", label: "Points", align: "right", render: (r) => (r.design_space && isNum(r.design_space.points_all) ? fmtInt(r.design_space.points_all) : null) },
                { key: "front", label: "Best trade-offs", title: "Designs on the Pareto front", align: "right", render: (r) => (isNum(r.front) ? fmtInt(r.front) : null) },
  ];
}
